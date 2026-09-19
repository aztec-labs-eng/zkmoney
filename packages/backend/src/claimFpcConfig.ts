/**
 * ClaimFPC's `configure` config — the only genuinely ClaimFPC-specific part of its deploy.
 * Everything else (idempotency, fee-juice funding, envelope emission) rides the deploy
 * framework's step graph in src/deploy.ts.
 *
 * The config is one-shot IMMUTABLE, so every input has to match the target chain exactly:
 * the Registry's EIP-712 domain separator (chain-scoped), the OxideAccountFactory + its clone
 * implementation, and the domain owner whose NameClaim signatures the FPC will accept.
 *
 * The deployment's RAILS are deploy data: `CLAIM_FPC_RAILS` names them, in the `rail_id` order
 * clients resolve through the published manifest. Each rail declares its gate, its allowance, and
 * which shape of policy it commits:
 *   - "open": a single `ByAny` entry — any private, non-FPC call an eligible user batches is
 *     dispatchable, and the spend brakes are that entry's flat per-batch budget, the fee-per-gas
 *     ceilings below, and the rail's allowance. No call set is committed, so an oxide deployment
 *     roll cannot invalidate this rail's sponsorship surface.
 *   - "per-call": the whitelist — one entry per sponsorable (target|class, selector), each budgeted
 *     from the sdk's measured gas inventory. Tighter, and coupled to both the product surface and
 *     the oxide deployment: every new sponsorable flow is a redeploy.
 * Either shape lets a subscriber hand one use to another address with the FPC's own
 * `gift_voucher`: "open" reaches it through its `BY_ANY` leaf, "per-call" through a `BY_SELF` entry.
 * The rail a gift lands on (`gate: "none"`) never refills and is never subscribed.
 * Every rail is deploy-time immutable — changing one means a new FPC.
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
  KIND_BY_ANY,
  KIND_BY_CLASS,
  KIND_BY_SELF,
  CLAIM_FPC_GATE_NONE,
  buildClaimFpcPolicy,
  bytes32ToFieldPair,
  gateSelector,
  padClaimFpcRails,
  serializeClaimFpcPolicyManifest,
  type ClaimFpcConfig,
  type ClaimFpcGateKind,
  type ClaimFpcRail,
  type ClaimFpcRailPolicySpec,
  type ClaimFpcWhitelistEntry,
} from "@obsidion/sdk"
import { PORTAL_CONSTANT_SECRET } from "@oxide/oxide-lib/oxide_constants.gen.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { CLAIM_FPC_MAX_BATCH_DA_GAS, CLAIM_FPC_MAX_BATCH_L2_GAS } from "@obsidion/core/constants"

/**
 * The deployer knob: the fee-per-gas the FPC is willing to sponsor, per dimension. The circuit
 * prices its own overhead gas with it, and every policy entry's budget is gas priced at the same
 * rate — the shared batch caps for the `ByAny` entry, the sdk's inventory gas for a per-call one —
 * so the worst case per batch is that gas x this knob.
 *
 * A sponsored batch declares the same gas as its limits (`claimFpcSponsoredFee`) and lets the
 * wallet price the fee-per-gas — the worst-case predicted min fee plus the base wallet's 1.5x
 * padding. The policy assert therefore reduces to a comparison of the two fee-per-gas figures:
 * sponsorship keeps working while `padded min fee <= 1e13` and pauses above it until the fee falls
 * or a redeploy raises the knob. That pause IS the drain brake under a sustained spike, and the
 * config is immutable by design.
 *
 * Reference (api.clustec.xyz/networks/{testnet,mainnet}/fees/stats + node getPredictedMinFees,
 * 2026-08-06): testnet L2 base fee ~1.95e12 fj per mana, worst predicted slot ~2.23e12, so a
 * sponsored tx declares ~3.35e12 — 1e13 leaves ~3x. DA base fee is 0 on both networks; DA gets the
 * same figure so a future nonzero DA price is pre-covered.
 */
const MAX_FEE_PER_DA_GAS = 10n ** 13n
const MAX_FEE_PER_L2_GAS = 10n ** 13n
/** Per-user sponsored-tx allowance per refill window on the open rail (its SubscriptionNote refills
 * to this cap). Matches the App-Attest FPC's MAX_DAILY_TX (libs/fpc). */
const MAX_DAILY_TX = 100
const REFILL_PERIOD_SECONDS = 86400n

/** The `ByAny` entry's per-batch budget: the shared caps at the knob's price. */
const BATCH_CAPS_MAX_FEE =
  BigInt(CLAIM_FPC_MAX_BATCH_DA_GAS) * MAX_FEE_PER_DA_GAS +
  BigInt(CLAIM_FPC_MAX_BATCH_L2_GAS) * MAX_FEE_PER_L2_GAS

/**
 * The policy shape the open rail commits (header). Flipping it to "per-call" is the whole switch:
 * that rail then commits the product's sponsorable set, and clients follow the manifest on their
 * own (`claimFpcPolicySponsorsAnyCall` picks which gas they declare).
 */
export type ClaimFpcPolicyMode = "open" | "per-call"
export const CLAIM_FPC_POLICY_MODE: ClaimFpcPolicyMode = "open"

/** The rail names clients declare. A deployment and its clients agree on these, not on ids. */
export const CLAIM_FPC_RAIL_REGISTRATION_BROADCAST = "registration-broadcast"
export const CLAIM_FPC_RAIL_REGISTERED = "registered"
export const CLAIM_FPC_RAIL_VOUCHER = "voucher"

/** One rail of the deployment: what admits users, what their batches may carry, how often. */
export interface RailSpec {
  name: string
  gate: ClaimFpcGateKind
  policy: ClaimFpcPolicyMode
  /** Sponsored txs per refill window. */
  maxTx: number
  /** Refill window in seconds; 0 never refills. */
  refillPeriod: bigint
}

/**
 * The rails this deploy configures, in `rail_id` order — the deployment's whole sponsorship offer.
 *
 * The broadcast rail is bounded by its ALLOWANCE, not by its call set: a NameClaim signature is
 * cheap for us to hand out and says nothing about whether the user paid, so it buys exactly one
 * batch, ever, with no refill. The batch itself is open, because what a registration has to send
 * is not ours to freeze — the SIPA broadcast today, whatever the flow needs tomorrow — and one
 * caps-bounded batch per L1 account is the whole exposure either way.
 *
 * Everything the product sponsors after registration rides the open rail, which refills and is
 * gated on the L1 NamePortal's message — the portal reads the NameRegistry's `nameOf`, so the
 * message exists only for an account that actually holds a name (docs/fees/fpc.md §2.4).
 *
 * The voucher rail has no gate anyone can pass: an open-rail subscriber hands one use to another
 * address with `gift_voucher`, and the single-use note lands here. It carries the open policy, so a
 * voucher is one of the gifter's own transactions handed over, and it never refills, which is what
 * keeps a gifted note from growing into an allowance (docs/fees/fpc.md §2.10).
 */
export const CLAIM_FPC_RAILS: RailSpec[] = [
  {
    name: CLAIM_FPC_RAIL_REGISTRATION_BROADCAST,
    gate: "nameClaim",
    policy: "open",
    maxTx: 1,
    refillPeriod: 0n,
  },
  {
    name: CLAIM_FPC_RAIL_REGISTERED,
    gate: "registration",
    policy: CLAIM_FPC_POLICY_MODE,
    maxTx: MAX_DAILY_TX,
    refillPeriod: REFILL_PERIOD_SECONDS,
  },
  {
    name: CLAIM_FPC_RAIL_VOUCHER,
    gate: "none",
    policy: "open",
    maxTx: 1,
    refillPeriod: 0n,
  },
]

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
 * Fingerprint of the constructor config, published in the profile's claimFpc meta beside the
 * deployed address so the deploy can tell an existing ClaimFPC apart from a still-correct one.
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

/** Restore constructor types after Noir ABI decoding, without changing the published hash format. */
export function hashDecodedClaimFpcConfig(decoded: Record<string, unknown>): string {
  const scalar = (value: unknown): bigint => {
    if (value instanceof Fr) return value.toBigInt()
    if (typeof value === "bigint") return value
    if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value)
    throw new Error("Invalid decoded ClaimFPC scalar")
  }
  const fields = new Set([
    "domain_owner_pub_key_x_hi",
    "domain_owner_pub_key_x_lo",
    "domain_owner_pub_key_y_hi",
    "domain_owner_pub_key_y_lo",
    "registry_domain_separator_hi",
    "registry_domain_separator_lo",
    "factory_address",
    "implementation_address",
    "name_portal_address",
    "claim_secret",
  ])
  const config = Object.fromEntries(
    Object.entries(decoded).map(([key, value]) => {
      if (fields.has(key)) return [key, new Fr(scalar(value))]
      if (key === "max_fee_per_da_gas" || key === "max_fee_per_l2_gas") return [key, scalar(value)]
      if (key !== "rails" || !Array.isArray(value))
        throw new Error(`Unknown ClaimFPC config member: ${key}`)
      return [
        key,
        value.map((rail: Record<string, unknown>) =>
          Object.fromEntries(
            Object.entries(rail).map(([member, amount]) => {
              const n = scalar(amount)
              if (member === "gate_selector" || member === "policy_root") return [member, new Fr(n)]
              if (member === "refill_period") return [member, n]
              if (member === "max_tx" && n >= 0n && n <= 0xffffffffn) return [member, Number(n)]
              throw new Error(`Unknown or invalid ClaimFPC rail member: ${member}`)
            }),
          ),
        ),
      ]
    }),
  )
  return hashClaimFpcConfig(config as unknown as ClaimFpcConfig)
}

/** What a per-call policy names: the sponsorable targets and the artifacts their selectors come from. */
export interface ClaimFpcPerCallPolicyInputs {
  /** The L2 oxide token this FPC sponsors transfers on. */
  token: AztecAddress
  artifacts: {
    token: ContractArtifact
    paylinkDirect: ContractArtifact
    paylinkEmail: ContractArtifact
    account: ContractArtifact
    /** The vendored SIPABroadcaster — every `broadcast_sipa_*` tier is committed BY_ADDRESS. */
    sipaBroadcaster: ContractArtifact
  }
  /**
   * SIPA self-broadcast: the broadcaster the committed call targets. Every per-call deployment
   * pins this — self-generated deposit addresses are part of the product surface.
   */
  sipa: {
    /** L2 SIPABroadcaster the committed broadcast call targets. */
    broadcaster: AztecAddress
  }
}

export interface ClaimFpcConfigInputs {
  /** L1 read client for the target chain. */
  l1: PublicClient
  /** oxide Registry (EIP-712 verifying contract). */
  registry: Hex
  /** oxide NamePortal — the only L1 sender the registration gate's message may come from. */
  namePortal: Hex
  /** OxideAccountFactory — CREATE2 deployer for user accounts. */
  factory: Hex
  implementation?: Hex
  /** L1 chain id; part of the EIP-712 domain, so a wrong value silently rejects every claim. */
  chainId: number
  /** Uncompressed secp256k1 domain-owner key (0x04 || x || y). */
  domainOwnerPubKey: Hex
  /** The compiled ClaimFPC: the rails' gate selectors are derived from the artifact deployed. */
  claimFpcArtifact: ContractArtifact
  /** The addresses and artifacts the rails' policies name on this deployment. */
  surface: ClaimFpcPerCallPolicyInputs
  /** The rails to configure; the shipped set by default. */
  rails?: RailSpec[]
}

/** An entry's ceiling: its gas at the knob's price. Pricing is the only fee decision here. */
function pricedFee(gas: ClaimFpcMeasuredTx): bigint {
  return BigInt(gas.daGas) * MAX_FEE_PER_DA_GAS + BigInt(gas.l2Gas) * MAX_FEE_PER_L2_GAS
}

async function selectorField(artifact: ContractArtifact, name: string): Promise<Fr> {
  const abi = artifact.functions.find((f) => f.name === name)
  if (!abi) throw new Error(`artifact "${artifact.name}" has no function "${name}"`)
  return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
}

/**
 * The per-call sponsorable set: oxide-token spends the wallet needs to move value (including the
 * L2→L1 `withdraw` exit, authorized via the token's `#[authorize_once]` authwit), the direct and
 * email paylink create/claim/refund pairs plus both flavors’ `claim_to_l1`, the alpha
 * account's intent-authorization entrypoint, and every payload tier of the vendored
 * `broadcast_sipa_*`.
 *
 * Every `max_fee` is DERIVED: the gas — and every model-vs-measured cross-check behind it — comes
 * from the sdk's `deriveClaimFpcGasBudgets`, which clients under such a policy declare as their
 * limits. The compiled circuit's own `CLAIM_FPC_OVERHEAD_GAS` goes in, so a deploy prices the
 * overhead the artifact it is about to deploy actually charges.
 */
export async function buildClaimFpcPerCallEntries(
  inputs: ClaimFpcPerCallPolicyInputs,
): Promise<ClaimFpcWhitelistEntry[]> {
  const { token, artifacts, sipa } = inputs
  const accountClassId = (await getContractClassFromArtifact(artifacts.account)).id
  const paylinkClassId = (await getContractClassFromArtifact(artifacts.paylinkDirect)).id
  const paylinkEmailClassId = (await getContractClassFromArtifact(artifacts.paylinkEmail)).id
  const tokenField = token.toField()

  const {
    mAuth,
    mSipa,
    mL1Operation,
    mL1OperationPair,
    mTransfer,
    mWithdraw,
    mPaylinkDeposit,
    mPaylinkClaim,
    mPaylinkClaimToL1,
    mPaylinkEmailClaimToL1,
    mPaylinkEmailClaim,
  } = deriveClaimFpcGasBudgets(claimFpcOverheadGas())

  return [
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
      target: paylinkClassId,
      selector: await selectorField(artifacts.paylinkDirect, "refund"),
      max_fee: pricedFee(mPaylinkClaim),
    },
    // Both exits can ride the registered rail or the escrow's own voucher.
    {
      kind: KIND_BY_CLASS,
      target: paylinkClassId,
      selector: await selectorField(artifacts.paylinkDirect, "claim_to_l1"),
      max_fee: pricedFee(mPaylinkClaimToL1),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkEmailClassId,
      selector: await selectorField(artifacts.paylinkEmail, "claim_to_l1"),
      max_fee: pricedFee(mPaylinkEmailClaimToL1),
    },
    // Email flavor: deposit (direct-deposit budget — both flavors emit one PaylinkNote + the
    // funding transfer), the recipient-authorized claim, and the sender-authorized refund.
    // The refund reuses the direct-claim budget (same escrow-note spend + payout, at most two
    // timestamp checks and no registry view).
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
      // `assert_valid` view (a third enqueued public call with its own execution gas).
      selector: await selectorField(artifacts.paylinkEmail, "claim"),
      max_fee: pricedFee(mPaylinkEmailClaim),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkEmailClassId,
      selector: await selectorField(artifacts.paylinkEmail, "refund"),
      max_fee: pricedFee(mPaylinkClaim),
    },
    {
      kind: KIND_BY_CLASS,
      target: accountClassId,
      selector: await selectorField(artifacts.account, "authorize_intents"),
      max_fee: pricedFee(mAuth),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: sipa.broadcaster.toField(),
      selector: await selectorField(artifacts.sipaBroadcaster, "broadcast_sipa"),
      max_fee: pricedFee(mSipa),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: sipa.broadcaster.toField(),
      selector: await selectorField(artifacts.sipaBroadcaster, "broadcast_l1_operation_2k"),
      max_fee: pricedFee(mL1Operation),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: sipa.broadcaster.toField(),
      selector: await selectorField(artifacts.sipaBroadcaster, "broadcast_l1_operation_pair_2k"),
      max_fee: pricedFee(mL1OperationPair),
    },
  ]
}

/**
 * The entries one rail commits. An open rail is exactly one `BY_ANY` leaf: it already matches the
 * FPC's own `gift_voucher`, so no separate `BY_SELF` leaf is needed. A per-call rail commits one,
 * at the gift's measured marginal like every other entry there.
 */
export async function buildClaimFpcRailEntries(
  spec: RailSpec,
  surface: ClaimFpcPerCallPolicyInputs,
  claimFpcArtifact: ContractArtifact,
): Promise<ClaimFpcWhitelistEntry[]> {
  if (spec.policy === "open") {
    return [{ kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: BATCH_CAPS_MAX_FEE }]
  }
  const entries = await buildClaimFpcPerCallEntries(surface)
  const { mGift } = deriveClaimFpcGasBudgets(claimFpcOverheadGas())
  entries.push({
    kind: KIND_BY_SELF,
    target: Fr.ZERO,
    selector: await selectorField(claimFpcArtifact, "gift_voucher"),
    max_fee: pricedFee(mGift),
  })
  return entries
}

/**
 * A rail with no gate is entered by gift alone, handing the open policy to someone no gate admitted,
 * so the deploy refuses the one configuration that would turn a gifted use into more than one tx: a
 * refill. The contract refuses such a gift too, but a deploy should fail before it funds an FPC no
 * gift can reach.
 */
function assertGiftRailSpec(spec: RailSpec): void {
  if (spec.gate === "none" && spec.refillPeriod !== 0n) {
    throw new Error(`ClaimFPC rail "${spec.name}" has no gate, so it must never refill`)
  }
}

/** The closed-gate sentinel must stay no function's selector, or that function would become a gate. */
async function assertGateNoneIsFree(artifact: ContractArtifact): Promise<void> {
  for (const fn of artifact.functions) {
    const selector = await FunctionSelector.fromNameAndParameters(fn.name, fn.parameters)
    if (selector.toField().equals(new Fr(CLAIM_FPC_GATE_NONE))) {
      throw new Error(`ClaimFPC function "${fn.name}" has the selector reserved for GATE_NONE`)
    }
  }
}

/**
 * Build the immutable `configure` payload: NameClaim eligibility constants, the spend brakes, and
 * one configured rail per `RailSpec` — plus the manifest clients resolve those rails by name from.
 */
export async function buildClaimFpcConfig(inputs: ClaimFpcConfigInputs) {
  const { l1, registry, namePortal, factory, chainId, domainOwnerPubKey } = inputs

  const implementation =
    inputs.implementation ??
    ((await l1.readContract({
      address: factory,
      abi: FACTORY_IMPLEMENTATION_ABI,
      functionName: "implementation",
    })) as Hex)

  const separator = toBytes(
    domainSeparator({
      domain: { name: "Oxide NameRegistry", version: "1", chainId, verifyingContract: registry },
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

  const specs = inputs.rails ?? CLAIM_FPC_RAILS
  await assertGateNoneIsFree(inputs.claimFpcArtifact)
  const configured: ClaimFpcRail[] = []
  const manifestRails: ClaimFpcRailPolicySpec[] = []
  for (const spec of specs) {
    assertGiftRailSpec(spec)
    const policy = await buildClaimFpcPolicy(
      await buildClaimFpcRailEntries(spec, inputs.surface, inputs.claimFpcArtifact),
    )
    configured.push({
      gate_selector: (await gateSelector(inputs.claimFpcArtifact, spec.gate)).toField(),
      policy_root: policy.root,
      max_tx: spec.maxTx,
      refill_period: spec.refillPeriod,
    })
    manifestRails.push({ name: spec.name, gate: spec.gate, policy })
  }

  const config: ClaimFpcConfig = {
    domain_owner_pub_key_x_hi: xHi,
    domain_owner_pub_key_x_lo: xLo,
    domain_owner_pub_key_y_hi: yHi,
    domain_owner_pub_key_y_lo: yLo,
    registry_domain_separator_hi: sepHi,
    registry_domain_separator_lo: sepLo,
    factory_address: new Fr(BigInt(factory)),
    implementation_address: new Fr(BigInt(implementation)),
    name_portal_address: new Fr(BigInt(namePortal)),
    max_fee_per_da_gas: MAX_FEE_PER_DA_GAS,
    max_fee_per_l2_gas: MAX_FEE_PER_L2_GAS,
    rails: padClaimFpcRails(configured),
    // Oxide's FPC funders deposit through the FeeJuicePortal with this constant's hash (their
    // `fpcFunder` / OxidePortal skim), so `refuel` must prove exactly this preimage.
    claim_secret: new Fr(PORTAL_CONSTANT_SECRET),
  }
  return { config, policyManifest: serializeClaimFpcPolicyManifest(manifestRails) }
}

/**
 * The oxide addresses a per-call policy commits entries for. They are deployment-coupled, so a
 * manifest missing any of them fails the deploy loudly instead of shipping an FPC that rejects the
 * flows it was meant to sponsor.
 */
export function resolveClaimFpcPerCallPins(
  tuple: OxideEnvTuple,
): Pick<ClaimFpcPerCallPolicyInputs, "token" | "sipa"> {
  if (!tuple.registry || !tuple.l2Token || !tuple.l2SipaBroadcaster || !tuple.pool) {
    throw new Error(
      "oxide manifest lacks the per-call policy surface (registry / l2Token / " +
        "l2SipaBroadcaster / pool) — a per-call ClaimFPC policy cannot pin its token and " +
        "self-broadcast entries without it",
    )
  }
  return {
    token: AztecAddress.fromStringUnsafe(tuple.l2Token),
    sipa: { broadcaster: AztecAddress.fromStringUnsafe(tuple.l2SipaBroadcaster) },
  }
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
    const response = await fetch(
      new URL("domain/info", opts.accountServiceUrl.replace(/\/?$/, "/")),
    )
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
    throw new Error(
      `KMS key ${keyArn} has KeySpec ${resp.KeySpec ?? "unknown"}, expected ECC_SECG_P256K1`,
    )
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

/**
 * `configure` is one-shot, so a live configured instance whose config differs from the intended
 * one cannot be fixed in place — the network's pinned salt (or password) must move. Silently keeping the stale
 * config would record a fresh configHash beside an instance that does not carry it.
 */
export function assertClaimFpcConfigMatches(
  intended: Record<string, unknown>,
  onchain: Record<string, unknown>,
  fpcAddress: AztecAddress,
): void {
  const scalar = (value: unknown): bigint => {
    if (typeof value === "bigint") return value
    if (typeof value === "number") return BigInt(value)
    const asObject = value as { toBigInt?: () => bigint; toString: () => string }
    if (typeof asObject?.toBigInt === "function") return asObject.toBigInt()
    return BigInt(asObject.toString())
  }
  // Structural: `rails` is an array of structs, and every field of every rail is part of the
  // deployment's sponsorship offer. Leaves normalize to bigint because the intended config holds
  // `Fr`s while `get_config` decodes the same values as plain numbers.
  const normalize = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(normalize).join(",")}]`
    const isStruct =
      value !== null &&
      typeof value === "object" &&
      typeof (value as { toBigInt?: unknown }).toBigInt !== "function"
    if (isStruct) {
      const record = value as Record<string, unknown>
      return `{${Object.keys(record)
        .sort()
        .map((key) => `${key}:${normalize(record[key])}`)
        .join(",")}}`
    }
    return scalar(value).toString()
  }
  const drifted = Object.keys(intended).filter(
    (key) => normalize(intended[key]) !== normalize(onchain[key]),
  )
  if (drifted.length > 0) {
    // A factory move is the expected drift shape now that oxide owns the factory: their manifest
    // moved while this instance stays bound to the old address. Name both and the full roll.
    const asAddress = (value: unknown) => `0x${scalar(value).toString(16).padStart(40, "0")}`
    const factoryDetail = drifted.includes("factory_address")
      ? ` The manifest's factory is ${asAddress(intended.factory_address)} but this instance is ` +
        `bound to ${asAddress(onchain.factory_address)}; a factory move needs a coordinated ` +
        `roll — a fresh ClaimFPC salt from oxide, an FPCFunderDAI redeploy, and a new instance.`
      : ""
    throw new Error(
      `ClaimFPC at ${fpcAddress.toString()} is already configured and its config drifted ` +
        `(${drifted.join(
          ", ",
        )}) — configure is one-shot, so a new config needs a fresh instance: ask oxide to seed a new ClaimFPC salt.` +
        factoryDetail,
    )
  }
}
