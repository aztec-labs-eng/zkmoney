/**
 * ClaimFPC's constructor config — the only genuinely ClaimFPC-specific part of its deploy.
 * Everything else (idempotency, fee-juice funding, registry recording) rides the shared
 * `deployIfNeeded` / `FPCManager` machinery.
 *
 * The config is deploy-time IMMUTABLE, so every input has to match the target chain exactly:
 * the Registry's EIP-712 domain separator (chain-scoped), the OxideAccountFactory + its clone
 * implementation, the domain owner whose NameClaim signatures the FPC will accept, and the
 * whitelist of calls it agrees to sponsor. A whitelisted class/selector change means a redeploy.
 */
import { readFileSync } from "fs"
import { createHash } from "crypto"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionSelector, type ContractArtifact } from "@aztec/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { domainSeparator, toBytes, type Hex, type PublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  CLAIM_FPC_GAS_TABLE,
  claimFpcOverheadGas,
  meterClaimFpcOverheadGas,
  type ClaimFpcMeasuredTx,
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  KIND_BY_SELF,
  bytes32ToFieldPair,
  computeSipaResolutionVkeyHash,
  fetchSipaResolverRecords,
  k1PointLimbs,
  makeClaimFpcConfig,
  sipaBroadcastSelector,
  type ClaimFpcConfig,
  resolverSelectionPolicy,
  selectManifestSipaResolver,
} from "@obsidion/sdk"
import {
  accountSetupEffects,
  authorizeIntentsEffects,
  privateSideEffectGas,
  publishDaEffects,
  sipaBroadcastEffects,
  worstPaylinkClaimMarginal,
  worstPaylinkDepositMarginal,
  worstTransferMarginal,
  worstWithdrawMarginal,
} from "./claimFpcGasModel.js"
import { OXIDE_ENV_PROFILES, Network } from "@obsidion/core/constants"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

/**
 * The deployer knob: the fee-per-gas the FPC is willing to sponsor, per dimension. Shipped in the
 * config, so the circuit prices its own overhead gas with it; entry ceilings are worst-case gas
 * (claimFpcGasModel.ts) priced at the same rate. Reference
 * (api.clustec.xyz/networks/{testnet,mainnet}/fees/stats, 2026-08-04): L2 base fee ~1.99e12 /
 * ~1.85e12 fj per mana, DA base fee 0 on both. Sponsored sends carry no explicit gas settings, so
 * upstream `BaseWallet.completeFeeOptions` prices them at its worst-case min-fee estimate x 1.5
 * padding; 1e13 = ~5x base clears that with room for a further base-fee rise. Above it,
 * sponsorship pauses until the fee falls or a redeploy raises the knob — the config is immutable,
 * and that pause IS the drain brake under a sustained spike. DA gets the same figure so a future
 * nonzero DA price is pre-covered.
 */
const MAX_FEE_PER_DA_GAS = 10n ** 13n
const MAX_FEE_PER_L2_GAS = 10n ** 13n
/** Per-user sponsored-tx allowance per refill window (the SubscriptionNote refills to this cap).
 * Matches the App-Attest FPC's MAX_DAILY_TX (libs/fpc). */
const MAX_DAILY_TX = 100
const REFILL_PERIOD_SECONDS = 86400n

/**
 * Whitelist fee derivation: the entrypoint's own overhead (protocol per-tx gas + the FPC's fixed
 * side effects) is the contract's `CLAIM_FPC_OVERHEAD_GAS`, which the circuit prices at the config's
 * fee-per-gas and charges once per batch — never a deploy input. Each entry budgets the WORST-CASE
 * MARGINAL of its call from the side-effect model (claimFpcGasModel.ts): fixed-shape calls get
 * their exact marginal, spend-bearing calls get the full recursion ladder with publish_da at its
 * capsule ceiling — explicit shapes, no multipliers. The measured table (CLAIM_FPC_GAS_TABLE) is
 * the model's canary: fixed shapes must match it to the gas, worst-case shapes must dominate it,
 * and the publish_da chunking must reproduce the measured claim pair exactly. A missing
 * measurement or a failed cross-check throws at config build: measure (CLAIMFPC_GAS_REPORT=1, sdk
 * fpc suites) and fix the model, never guess.
 */
function measuredTx(key: string): ClaimFpcMeasuredTx {
  const measured = CLAIM_FPC_GAS_TABLE[key]
  if (!measured) {
    throw new Error(
      `ClaimFPC gas table has no measurement "${key}" — regenerate it with ` +
        `CLAIMFPC_GAS_REPORT=1 (packages/sdk fpc test suites) before deploying`,
    )
  }
  return measured
}

function gasSub(a: ClaimFpcMeasuredTx, b: ClaimFpcMeasuredTx, what: string): ClaimFpcMeasuredTx {
  const daGas = a.daGas - b.daGas
  const l2Gas = a.l2Gas - b.l2Gas
  if (daGas < 0 || l2Gas < 0) {
    throw new Error(
      `ClaimFPC gas derivation: negative marginal for ${what} (da=${daGas}, l2=${l2Gas}) — ` +
        `the gas table is inconsistent; re-measure it whole with CLAIMFPC_GAS_REPORT=1`,
    )
  }
  return { daGas, l2Gas }
}

function pricedFee(gas: ClaimFpcMeasuredTx): bigint {
  return BigInt(gas.daGas) * MAX_FEE_PER_DA_GAS + BigInt(gas.l2Gas) * MAX_FEE_PER_L2_GAS
}

/** A fixed-shape flavor's model must reproduce its measured marginal to the gas. */
function assertModelExact(what: string, model: ClaimFpcMeasuredTx, measured: ClaimFpcMeasuredTx) {
  if (model.daGas !== measured.daGas || model.l2Gas !== measured.l2Gas) {
    throw new Error(
      `ClaimFPC gas model drift for ${what}: model da=${model.daGas} l2=${model.l2Gas}, ` +
        `measured da=${measured.daGas} l2=${measured.l2Gas} — a metering constant or the ` +
        `contract's side effects moved; fix claimFpcGasModel.ts and re-measure the table ` +
        `(CLAIMFPC_GAS_REPORT=1, sdk fpc suites)`,
    )
  }
}

/** A worst-case budget must dominate every measured shape of its flavor, per dimension. */
function assertModelDominates(
  what: string,
  model: ClaimFpcMeasuredTx,
  measured: ClaimFpcMeasuredTx,
) {
  if (model.daGas < measured.daGas || model.l2Gas < measured.l2Gas) {
    throw new Error(
      `ClaimFPC worst-case budget for ${what} (da=${model.daGas}, l2=${model.l2Gas}) does not ` +
        `cover the measured shape (da=${measured.daGas}, l2=${measured.l2Gas}) — the sponsored ` +
        `shape policy in claimFpcGasModel.ts is too tight or the model dropped a side effect`,
    )
  }
}

/**
 * The overhead the circuit charges (ClaimFPC's `CLAIM_FPC_OVERHEAD_GAS` global), verified two ways
 * before anything is derived from it: against the metering constants TS computes the same value
 * from — a mismatch is Noir/TS drift, usually an aztec bump the contract's literal hasn't followed —
 * and against the table, where `sponsor[sipa]` and the subscribe pair give an independent,
 * measurement-only value of the same constant.
 */
function verifiedOverheadGas(): ClaimFpcMeasuredTx {
  const base = claimFpcOverheadGas()
  const metered = meterClaimFpcOverheadGas()
  if (base.daGas !== metered.daGas || base.l2Gas !== metered.l2Gas) {
    throw new Error(
      `ClaimFPC overhead gas drift: the contract's CLAIM_FPC_OVERHEAD_GAS charges da=${base.daGas} ` +
        `l2=${base.l2Gas}, the kernel's metering constants give da=${metered.daGas} ` +
        `l2=${metered.l2Gas} — update the global in claim_fpc/src/main.nr, rebuild the artifact, ` +
        "and re-measure the gas table",
    )
  }
  const mSipa = gasSub(
    measuredTx("subscribe[account_setup,fpc.broadcast_sipa_with_proof]"),
    measuredTx("subscribe[account_setup]"),
    "sipa (subscribe pair)",
  )
  const observed = gasSub(measuredTx("sponsor[fpc.broadcast_sipa_with_proof]"), mSipa, "base")
  if (observed.daGas !== base.daGas || observed.l2Gas !== base.l2Gas) {
    throw new Error(
      `ClaimFPC overhead gas mismatch: the contract charges da=${base.daGas} l2=${base.l2Gas}, ` +
        `measured da=${observed.daGas} l2=${observed.l2Gas} — protocol metering constants ` +
        `drifted or the gas table is stale; re-measure with CLAIMFPC_GAS_REPORT=1`,
    )
  }
  return base
}

/**
 * All gas budgets the whitelist derives from: the verified base, the fixed-shape marginals
 * (asserted equal to their measured values), and the worst-case spend budgets (asserted to
 * dominate theirs). Exported so a unit test exercises the same derivation — every cross-check
 * included — that the deploy runs.
 */
export function deriveClaimFpcGasBudgets() {
  const base = verifiedOverheadGas()

  // Fixed-shape flavors: the side-effect model must reproduce the measured marginal exactly.
  const mAuth = privateSideEffectGas(authorizeIntentsEffects())
  assertModelExact(
    "authorize_intents",
    mAuth,
    gasSub(measuredTx("sponsor[authorize_intents]"), base, "authorize_intents"),
  )
  const mSipa = privateSideEffectGas(sipaBroadcastEffects())
  assertModelExact(
    "broadcast_sipa_with_proof",
    mSipa,
    gasSub(measuredTx("sponsor[fpc.broadcast_sipa_with_proof]"), base, "sipa"),
  )
  const mSetup = privateSideEffectGas(accountSetupEffects())
  assertModelExact(
    "account_setup",
    mSetup,
    gasSub(measuredTx("subscribe[account_setup]"), base, "setup"),
  )
  assertModelExact(
    "account_setup (sipa shape)",
    mSetup,
    gasSub(
      gasSub(
        measuredTx("subscribe[account_setup,fpc.broadcast_sipa_with_proof]"),
        base,
        "setup+sipa",
      ),
      mSipa,
      "setup (sipa shape)",
    ),
  )

  // publish_da chunking canary: the measured claim pair differs by exactly the floor payload
  // (1 created note, 1 required nullifier, no withdrawals).
  assertModelExact(
    "publish_da floor (claim pair)",
    privateSideEffectGas(
      publishDaEffects({ teeNotes: 1, requiredNullifiers: 1, withdrawalMessageHashes: 0 }),
    ),
    gasSub(
      measuredTx("sponsor[authorize_intents,paylink_direct.claim,oxide_token.publish_da]"),
      measuredTx("sponsor[authorize_intents,paylink_direct.claim]"),
      "publish_da floor",
    ),
  )

  // Spend-bearing flavors: worst-case shape budgets, publish_da leg included (it never runs apart
  // from the op feeding it, so the pair is budgeted as one and its own entry is zero). Each must
  // dominate the measured shape of the same batch.
  const teeOpMeasured = (key: string) => gasSub(gasSub(measuredTx(key), base, key), mAuth, key)
  const mTransfer = worstTransferMarginal()
  assertModelDominates(
    "oxide_token.transfer",
    mTransfer,
    teeOpMeasured("sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da]"),
  )
  const mWithdraw = worstWithdrawMarginal()
  assertModelDominates(
    "oxide_token.withdraw",
    mWithdraw,
    teeOpMeasured("sponsor[authorize_intents,oxide_token.withdraw,oxide_token.publish_da]"),
  )
  const mPaylinkDeposit = worstPaylinkDepositMarginal()
  assertModelDominates(
    "paylink_direct.deposit",
    mPaylinkDeposit,
    teeOpMeasured("sponsor[authorize_intents,paylink_direct.deposit,oxide_token.publish_da]"),
  )
  const mPaylinkClaim = worstPaylinkClaimMarginal(
    measuredTx("sponsor[authorize_intents,paylink_direct.claim]"),
    base,
    mAuth,
  )
  assertModelDominates(
    "paylink_direct.claim",
    mPaylinkClaim,
    teeOpMeasured("sponsor[authorize_intents,paylink_direct.claim,oxide_token.publish_da]"),
  )

  return { base, mAuth, mSipa, mSetup, mTransfer, mWithdraw, mPaylinkDeposit, mPaylinkClaim }
}

const FACTORY_IMPLEMENTATION_ABI = [
  {
    name: "implementation",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
] as const

/**
 * Canonical form of a config value: bigints tagged (so `1n` and `"1"` differ), field-like objects
 * reduced to their hex, plain objects key-sorted. Structural rather than field-by-field so a new
 * config member is covered the day it is added, not the day someone remembers to hash it.
 */
function canonicalConfigValue(value: unknown): unknown {
  if (typeof value === "bigint") return `bigint:${value}`
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) return value.map(canonicalConfigValue)
  if (typeof value === "object") {
    const hex = String(value)
    // Fr / AztecAddress and friends stringify to 0x-hex; take that over their internal layout.
    if (hex.startsWith("0x")) return hex
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalConfigValue(record[key])]),
    )
  }
  return value
}

/**
 * Fingerprint of the constructor config, recorded in the address registry beside the deployed
 * address so the deploy can tell an existing ClaimFPC apart from a still-correct one.
 *
 * The config is immutable on-chain and every input is deployment-coupled — the oxide token and
 * SIPA broadcaster addresses, the registry's EIP-712 domain separator, the account factory and its
 * clone implementation. An oxide roll moves those without moving anything the address-based
 * idempotency check looks at, so a live FPC keeps sponsoring a dead deployment and the only
 * outward symptom is that every sponsored call is rejected.
 */
export function hashClaimFpcConfig(config: ClaimFpcConfig): string {
  const canonical = JSON.stringify(canonicalConfigValue(config))
  return `0x${createHash("sha256").update(canonical).digest("hex")}`
}

export interface ClaimFpcConfigInputs {
  /** L1 read client for the target chain. */
  l1: PublicClient
  /** oxide Registry (EIP-712 verifying contract). */
  registry: Hex
  /** OxideAccountFactory — CREATE2 deployer for user accounts. */
  factory: Hex
  /** L1 chain id; part of the EIP-712 domain, so a wrong value silently rejects every claim. */
  chainId: number
  /** Uncompressed secp256k1 domain-owner key (0x04 || x || y). */
  domainOwnerPubKey: Hex
  /** The L2 oxide token this FPC sponsors transfers on. */
  token: AztecAddress
  artifacts: {
    token: ContractArtifact
    paylinkDirect: ContractArtifact
    account: ContractArtifact
    /** The FPC's own artifact — `broadcast_sipa_with_proof` is whitelisted BY_SELF. */
    claimFpc: ContractArtifact
  }
  /**
   * Proof-gated SIPA self-broadcast. Omit to deploy with it disabled (zero config — no vkey can hash
   * to zero, so every proof is rejected, and no BY_SELF entry is emitted); a deployment that wants
   * self-generated deposit addresses must pin the broadcaster and the resolver whose key its users
   * derive against.
   */
  sipa?: {
    /** L2 SIPABroadcaster the sponsored call dispatches into. */
    broadcaster: AztecAddress
    /** The resolver's registry stealth key — the ECDH counterparty every client resolves against. */
    resolverStealthPublicKey: { x: bigint; y: bigint }
  }
}

async function selectorField(artifact: ContractArtifact, name: string): Promise<Fr> {
  const abi = artifact.functions.find((f) => f.name === name)
  if (!abi) throw new Error(`artifact "${artifact.name}" has no function "${name}"`)
  return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
}

/**
 * The sponsorable call set: asserted-token spends the wallet needs to move value (including the
 * L2→L1 `withdraw` exit, authorized via the token's `#[authorize_once]` authwit), the direct
 * paylink create/claim pair, the alpha account's setup + intent-authorization entrypoints, and —
 * when SIPA is pinned — the FPC's own `broadcast_sipa_with_proof`.
 */
export async function buildClaimFpcConfig(inputs: ClaimFpcConfigInputs) {
  const { l1, registry, factory, chainId, domainOwnerPubKey, token, artifacts, sipa } = inputs

  const implementation = (await l1.readContract({
    address: factory,
    abi: FACTORY_IMPLEMENTATION_ABI,
    functionName: "implementation",
  })) as Hex

  const separator = toBytes(
    domainSeparator({
      domain: { name: "Oxide AccountRegistry", version: "1", chainId, verifyingContract: registry },
    }),
  )
  const ownerPub = toBytes(domainOwnerPubKey)
  if (ownerPub.length !== 65 || ownerPub[0] !== 0x04) {
    throw new Error(
      `domain owner public key must be 65 bytes uncompressed (0x04 || x || y), got ${ownerPub.length}`,
    )
  }
  const [xHi, xLo] = bytes32ToFieldPair(ownerPub.slice(1, 33))
  const [yHi, yLo] = bytes32ToFieldPair(ownerPub.slice(33, 65))
  const [sepHi, sepLo] = bytes32ToFieldPair(separator)

  const accountClassId = (await getContractClassFromArtifact(artifacts.account)).id
  const paylinkClassId = (await getContractClassFromArtifact(artifacts.paylinkDirect)).id
  const tokenField = token.toField()

  const resolverKey = sipa ? k1PointLimbs(sipa.resolverStealthPublicKey) : null

  const { mAuth, mSipa, mSetup, mTransfer, mWithdraw, mPaylinkDeposit, mPaylinkClaim } =
    deriveClaimFpcGasBudgets()

  return makeClaimFpcConfig({
    domain_owner_pub_key_x_hi: xHi,
    domain_owner_pub_key_x_lo: xLo,
    domain_owner_pub_key_y_hi: yHi,
    domain_owner_pub_key_y_lo: yLo,
    registry_domain_separator_hi: sepHi,
    registry_domain_separator_lo: sepLo,
    factory_address: new Fr(BigInt(factory)),
    implementation_address: new Fr(BigInt(implementation)),
    max_daily_tx: MAX_DAILY_TX,
    sipa_broadcaster: sipa?.broadcaster ?? AztecAddress.ZERO,
    sipa_resolver_pub_key_x_lo: resolverKey?.xLo ?? Fr.ZERO,
    sipa_resolver_pub_key_x_hi: resolverKey?.xHi ?? Fr.ZERO,
    sipa_resolver_pub_key_y_lo: resolverKey?.yLo ?? Fr.ZERO,
    sipa_resolver_pub_key_y_hi: resolverKey?.yHi ?? Fr.ZERO,
    sipa_vkey_hash: sipa ? await computeSipaResolutionVkeyHash() : Fr.ZERO,
    refill_period: REFILL_PERIOD_SECONDS,
    max_fee_per_da_gas: MAX_FEE_PER_DA_GAS,
    max_fee_per_l2_gas: MAX_FEE_PER_L2_GAS,
    entries: [
      {
        kind: KIND_BY_ADDRESS,
        target: tokenField,
        selector: await selectorField(artifacts.token, "transfer"),
        max_fee: pricedFee(mTransfer),
      },
      {
        kind: KIND_BY_ADDRESS,
        target: tokenField,
        selector: await selectorField(artifacts.token, "withdraw"),
        max_fee: pricedFee(mWithdraw),
      },
      {
        kind: KIND_BY_ADDRESS,
        target: tokenField,
        selector: await selectorField(artifacts.token, "publish_da"),
        // Zero: publish_da only ever rides a batch beside the op whose DA it publishes (it cannot
        // even simulate alone — the TEE metadata capsule is mandatory), and every op entry above
        // already budgets its own publish_da leg. Padding a batch with publish_da adds nothing.
        max_fee: 0n,
      },
      {
        kind: KIND_BY_CLASS,
        target: paylinkClassId,
        selector: await selectorField(artifacts.paylinkDirect, "deposit"),
        max_fee: pricedFee(mPaylinkDeposit),
      },
      {
        kind: KIND_BY_CLASS,
        target: paylinkClassId,
        selector: await selectorField(artifacts.paylinkDirect, "claim"),
        max_fee: pricedFee(mPaylinkClaim),
      },
      {
        kind: KIND_BY_CLASS,
        target: accountClassId,
        selector: await selectorField(artifacts.account, "entrypoint_setup_intents_only"),
        max_fee: pricedFee(mSetup),
      },
      {
        kind: KIND_BY_CLASS,
        target: accountClassId,
        selector: await selectorField(artifacts.account, "authorize_intents"),
        max_fee: pricedFee(mAuth),
      },
      // The SIPA broadcast rides a batch like any other call, so it needs an entry to be
      // dispatchable at all. Omitted when SIPA is unpinned, matching the zeroed config block.
      ...(sipa
        ? [
            {
              kind: KIND_BY_SELF,
              target: Fr.ZERO,
              selector: await sipaBroadcastSelector(artifacts.claimFpc),
              max_fee: pricedFee(mSipa),
            },
          ]
        : []),
    ],
  })
}

/**
 * The SIPA self-broadcast pins for a deploy target, or undefined when the manifest has no SIPA
 * surface (the entrypoint then deploys disabled). The resolver is chosen with the SAME policy the
 * wallet's discovery and signup paths use — pinning one resolver's key while clients derive
 * against another rejects every proof, and the config is immutable, so a mismatch means a redeploy.
 */
export async function resolveClaimFpcSipaPins(
  l1: PublicClient,
  tuple: OxideEnvTuple,
  network: Network,
): Promise<ClaimFpcConfigInputs["sipa"]> {
  if (!tuple.registry || !tuple.l2SipaBroadcaster || !tuple.pool || !tuple.depositFeeStore) {
    return undefined
  }
  const records = await fetchSipaResolverRecords(l1, tuple.registry as Hex)
  const resolver = selectManifestSipaResolver(records, {
    pool: tuple.pool,
    depositFeeStore: tuple.depositFeeStore,
    resolverGatewayUrl: tuple.resolverGatewayUrl,
    ...resolverSelectionPolicy(network),
  })
  return {
    broadcaster: AztecAddress.fromStringUnsafe(tuple.l2SipaBroadcaster),
    resolverStealthPublicKey: resolver.resolverPublicKey,
  }
}

/**
 * The oxide tuple for a deploy target. `deployContracts` runs ContractService with the oxide
 * overlay deliberately disabled (the local registry file is its source of truth), so the manifest
 * is loaded here rather than through `getOxideClient()`. Sandbox reads the file
 * `deploySandboxOxide.ts` just wrote; other networks fetch the shipped profile.
 */
export async function loadOxideTupleForDeploy(
  network: Network,
  sandboxManifestPath: string,
): Promise<OxideEnvTuple> {
  const override = process.env.OXIDE_MANIFEST_URL
  if (network === Network.SANDBOX && !override) {
    const manifest = JSON.parse(readFileSync(sandboxManifestPath, "utf8"))
    const version = process.env.OXIDE_SANDBOX_VERSION || "v4"
    return extractOxideEnvTuple(manifest, version).tuple
  }

  const profile = OXIDE_ENV_PROFILES[network]
  const manifestUrl = override ?? profile?.manifestUrl
  const version = process.env.OXIDE_VERSION ?? profile?.version
  if (!manifestUrl || !version) {
    throw new Error(
      `no oxide manifest profile for network "${network}" — set OXIDE_MANIFEST_URL and OXIDE_VERSION`,
    )
  }
  const response = await fetch(manifestUrl)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${manifestUrl})`)
  return extractOxideEnvTuple(await response.json(), version).tuple
}

/**
 * The domain owner's PUBLIC key, in precedence order: an explicit pin, a locally-held private key
 * (sandbox, where the deploy script also owns the signer), then the running account-service. A
 * public key is not a secret — it is recoverable from any signature the owner has produced.
 */
export async function resolveDomainOwnerPubKey(opts: {
  accountServiceUrl?: string
  /** Sandbox: the generated env file `deploySandboxOxide.ts` writes. */
  envFile?: string
}): Promise<Hex> {
  const pinned = process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY
  if (pinned) return pinned as Hex

  const privateKey =
    process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY ??
    (opts.envFile
      ? readEnvValue(opts.envFile, "OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY")
      : undefined)
  if (privateKey) return privateKeyToAccount(privateKey as Hex).publicKey

  if (opts.accountServiceUrl) {
    const response = await fetch(`${opts.accountServiceUrl}/domain/info`)
    if (!response.ok) {
      throw new Error(`account-service /domain/info HTTP ${response.status}`)
    }
    const info = (await response.json()) as { domainOwnerPubKey?: string }
    if (info.domainOwnerPubKey) return info.domainOwnerPubKey as Hex
  }

  throw new Error(
    "cannot resolve the domain owner public key — set CLAIM_FPC_DOMAIN_OWNER_PUBKEY, or point " +
      "ACCOUNT_SERVICE_URL at an account-service whose /domain/info exposes it",
  )
}

function readEnvValue(file: string, key: string): string | undefined {
  try {
    const line = readFileSync(file, "utf8")
      .split("\n")
      .find((l) => l.startsWith(`${key}=`))
    return line
      ?.slice(key.length + 1)
      .trim()
      .replace(/^"|"$/g, "")
  } catch {
    return undefined
  }
}
