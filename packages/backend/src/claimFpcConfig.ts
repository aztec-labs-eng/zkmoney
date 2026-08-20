/**
 * ClaimFPC's `configure` config — the only genuinely ClaimFPC-specific part of its deploy.
 * Everything else (idempotency, fee-juice funding, registry recording) rides the deploy
 * framework's step graph in src/deploy.ts.
 *
 * The config is one-shot IMMUTABLE, so every input has to match the target chain exactly:
 * the Registry's EIP-712 domain separator (chain-scoped), the OxideAccountFactory + its clone
 * implementation, the domain owner whose NameClaim signatures the FPC will accept, and the
 * whitelist of calls it agrees to sponsor. A whitelisted class/selector change means a redeploy.
 */
import { readFileSync } from "fs"
import { createHash } from "crypto"
import { KMSClient, GetPublicKeyCommand } from "@aws-sdk/client-kms"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionSelector, type ContractArtifact } from "@aztec/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { domainSeparator, toBytes, type Hex, type PublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  claimFpcOverheadGas,
  deriveClaimFpcGasBudgets,
  type ClaimFpcMeasuredTx,
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  buildClaimFpcPolicy,
  bytes32ToFieldPair,
  serializeClaimFpcPolicy,
  type ClaimFpcConfig,
} from "@obsidion/sdk"
import { PORTAL_CONSTANT_SECRET } from "@oxide/oxide-lib/oxide_constants.gen.js"
import type { OxideEnvTuple } from "@obsidion/core/types"

/**
 * The deployer knob: the fee-per-gas the FPC is willing to sponsor, per dimension. Shipped in the
 * config, so the circuit prices its own overhead gas with it; entry ceilings are worst-case gas
 * (the sdk's claimFpcGasModel.ts) priced at the same rate.
 *
 * A sponsored batch declares that same worst-case gas as its limits (`claimFpcSponsoredFee`) and
 * lets the wallet price it — the worst-case predicted min fee plus the base wallet's 1.5x padding.
 * The whitelist assert therefore reduces to a comparison of the two fee-per-gas figures, and this
 * knob is exactly the headroom: sponsorship keeps working while `padded min fee <= 1e13` and pauses
 * above it until the fee falls or a redeploy raises the knob. That pause IS the drain brake under a
 * sustained spike, and the config is immutable by design.
 *
 * Reference (api.clustec.xyz/networks/{testnet,mainnet}/fees/stats + node getPredictedMinFees,
 * 2026-08-06): testnet L2 base fee ~1.95e12 fj per mana, worst predicted slot ~2.23e12, so a
 * sponsored tx declares ~3.35e12 — 1e13 leaves ~3x. DA base fee is 0 on both networks; DA gets the
 * same figure so a future nonzero DA price is pre-covered.
 */
const MAX_FEE_PER_DA_GAS = 10n ** 13n
const MAX_FEE_PER_L2_GAS = 10n ** 13n
/** Per-user sponsored-tx allowance per refill window (the SubscriptionNote refills to this cap).
 * Matches the App-Attest FPC's MAX_DAILY_TX (libs/fpc). */
const MAX_DAILY_TX = 100
const REFILL_PERIOD_SECONDS = 86400n

/**
 * An entry's ceiling: its inventory gas at the knob's price. The gas itself — and every
 * model-vs-measured cross-check behind it — comes from the sdk's `deriveClaimFpcGasBudgets`, which
 * clients use to declare the same numbers as limits. Pricing is the only fee decision left here.
 */
function pricedFee(gas: ClaimFpcMeasuredTx): bigint {
  return BigInt(gas.daGas) * MAX_FEE_PER_DA_GAS + BigInt(gas.l2Gas) * MAX_FEE_PER_L2_GAS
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
    paylinkEmail: ContractArtifact
    account: ContractArtifact
    /** The vendored SIPABroadcaster — its `broadcast_sipa` is whitelisted BY_ADDRESS. */
    sipaBroadcaster: ContractArtifact
  }
  /**
   * SIPA self-broadcast: the broadcaster the whitelisted call targets. Every deployment pins
   * this — self-generated deposit addresses are part of the product surface.
   */
  sipa: {
    /** L2 SIPABroadcaster the whitelisted broadcast call targets. */
    broadcaster: AztecAddress
  }
}

async function selectorField(artifact: ContractArtifact, name: string): Promise<Fr> {
  const abi = artifact.functions.find((f) => f.name === name)
  if (!abi) throw new Error(`artifact "${artifact.name}" has no function "${name}"`)
  return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
}

/**
 * The sponsorable call set: asserted-token spends the wallet needs to move value (including the
 * L2→L1 `withdraw` exit, authorized via the token's `#[authorize_once]` authwit), the direct and
 * email paylink create/claim pairs plus the email post-expiry refund, the alpha account's setup +
 * intent-authorization entrypoints, and the FPC's own `broadcast_sipa`.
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
  const paylinkEmailClassId = (await getContractClassFromArtifact(artifacts.paylinkEmail)).id
  const tokenField = token.toField()

  // The compiled circuit's own `CLAIM_FPC_OVERHEAD_GAS` goes in, so a deploy prices the overhead
  // the artifact it is about to deploy actually charges. Clients pass nothing and get the
  // metering-constant derivation, which this asserts equal to the artifact's number.
  const {
    mAuth,
    mSipa,
    mSetup,
    mRecover,
    mRecoverSetup,
    mTransfer,
    mWithdraw,
    mPaylinkDeposit,
    mPaylinkClaim,
    mPaylinkEmailClaim,
  } = deriveClaimFpcGasBudgets(claimFpcOverheadGas())

  const entries = [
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
    // Email flavor: deposit (direct-deposit budget — both flavors emit one PaylinkNote + the
    // funding transfer), the recipient-authorized claim, and the post-expiry sender-authorized
    // refund. The grace refund is fee-paying only — web links deposit with from_claimable = 0,
    // so it has no window there. The refund reuses the direct-claim budget (same escrow-note
    // spend + payout, one timestamp check instead of two + the registry view).
    {
      kind: KIND_BY_CLASS,
      target: paylinkEmailClassId,
      selector: await selectorField(artifacts.paylinkEmail, "deposit"),
      max_fee: pricedFee(mPaylinkDeposit),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkEmailClassId,
      // Own budget: same structural spend as the direct claim plus the OidcKeyRegistry
      // `assert_valid` view (a third enqueued public call with its own AVM residual).
      selector: await selectorField(artifacts.paylinkEmail, "claim"),
      max_fee: pricedFee(mPaylinkEmailClaim),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkEmailClassId,
      selector: await selectorField(artifacts.paylinkEmail, "refund_post_claim"),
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
    // Self-service recovery rides the sponsored rail — the only fee path on live networks
    // (sponsorFPC deploys dry on mainnet).
    {
      kind: KIND_BY_CLASS,
      target: accountClassId,
      selector: await selectorField(artifacts.account, "recover_account"),
      max_fee: pricedFee(mRecover),
    },
    {
      kind: KIND_BY_CLASS,
      target: accountClassId,
      selector: await selectorField(artifacts.account, "recover_account_setup"),
      max_fee: pricedFee(mRecoverSetup),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: sipa.broadcaster.toField(),
      selector: await selectorField(artifacts.sipaBroadcaster, "broadcast_sipa"),
      max_fee: pricedFee(mSipa),
    },
  ]
  const policy = await buildClaimFpcPolicy(entries)
  const config: ClaimFpcConfig = {
    domain_owner_pub_key_x_hi: xHi,
    domain_owner_pub_key_x_lo: xLo,
    domain_owner_pub_key_y_hi: yHi,
    domain_owner_pub_key_y_lo: yLo,
    registry_domain_separator_hi: sepHi,
    registry_domain_separator_lo: sepLo,
    factory_address: new Fr(BigInt(factory)),
    implementation_address: new Fr(BigInt(implementation)),
    max_daily_tx: MAX_DAILY_TX,
    refill_period: REFILL_PERIOD_SECONDS,
    max_fee_per_da_gas: MAX_FEE_PER_DA_GAS,
    max_fee_per_l2_gas: MAX_FEE_PER_L2_GAS,
    policy_root: policy.root,
    // Oxide's FPC funders deposit through the FeeJuicePortal with this constant's hash (their
    // `fpcFunder` / OxidePortal skim), so `refuel` must prove exactly this preimage.
    claim_secret: new Fr(PORTAL_CONSTANT_SECRET),
  }
  return { config, policyManifest: serializeClaimFpcPolicy(policy) }
}

/**
 * The SIPA self-broadcast pin for a deploy target. Every ClaimFPC deployment carries it, so a
 * manifest without the SIPA surface fails the deploy loudly instead of shipping an FPC that
 * rejects every broadcast.
 */
export function resolveClaimFpcSipaPins(tuple: OxideEnvTuple): ClaimFpcConfigInputs["sipa"] {
  if (!tuple.registry || !tuple.l2SipaBroadcaster || !tuple.pool || !tuple.depositFeeStore) {
    throw new Error(
      "oxide manifest lacks the SIPA surface (registry / l2SipaBroadcaster / pool / " +
        "depositFeeStore) — ClaimFPC cannot pin its self-broadcast config without it",
    )
  }
  return { broadcaster: AztecAddress.fromStringUnsafe(tuple.l2SipaBroadcaster) }
}

export { loadOxideTupleForDeploy } from "./oxideEnv.js"

/**
 * The domain owner's PUBLIC key, in precedence order: an explicit pin, the domainOwner KMS key
 * itself (the tier's key-arn fact — GetPublicKey means the pubkey can never diverge from the key
 * the service signs with), a locally-held private key (sandbox, where the deploy script also owns
 * the signer), then the running account-service. A public key is not a secret — it is recoverable
 * from any signature the owner has produced.
 */
export async function resolveDomainOwnerPubKey(opts: {
  accountServiceUrl?: string
  /** Sandbox: the generated env file `deploySandboxOxide.ts` writes. */
  envFile?: string
}): Promise<Hex> {
  const pinned = process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY
  if (pinned) return pinned as Hex

  const kmsKeyArn = process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
  if (kmsKeyArn) return kmsPublicKey(kmsKeyArn)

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
    "cannot resolve the domain owner public key — set CLAIM_FPC_DOMAIN_OWNER_PUBKEY or " +
      "CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN, or point ACCOUNT_SERVICE_URL at an account-service " +
      "whose /domain/info exposes it",
  )
}

/** GetPublicKey → uncompressed 0x04||x||y. An ECC_SECG_P256K1 SPKI carries the point in its last 65 bytes. */
async function kmsPublicKey(keyArn: string): Promise<Hex> {
  const region = process.env.AWS_REGION ?? /^arn:aws:kms:([a-z0-9-]+):/.exec(keyArn)?.[1]
  const resp = await new KMSClient({ region }).send(new GetPublicKeyCommand({ KeyId: keyArn }))
  if (!resp.PublicKey) throw new Error(`KMS GetPublicKey(${keyArn}) returned no PublicKey`)
  if (resp.KeySpec !== "ECC_SECG_P256K1") {
    throw new Error(`KMS key ${keyArn} has KeySpec ${resp.KeySpec ?? "unknown"}, expected ECC_SECG_P256K1`)
  }
  const spki = Buffer.from(resp.PublicKey)
  if (spki.length < 65 || spki[spki.length - 65] !== 0x04) {
    throw new Error(`KMS key ${keyArn}: SPKI is not an uncompressed secp256k1 point`)
  }
  return `0x04${spki.subarray(spki.length - 64).toString("hex")}` as Hex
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
