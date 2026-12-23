/**
 * ClaimFPC's `configure` payload, and the checks that a live instance still carries it.
 *
 * The config is set once and is immutable, so every input has to match the target chain: the
 * Registry's EIP-712 domain separator, the OxideAccountFactory and its clone implementation, the
 * domain owner whose NameClaim signatures the FPC accepts, the relay ledger, and the rails of
 * `CLAIM_FPC_RAILS`. A change to any of them needs a new ClaimFPC.
 */
import { createHash } from "crypto"
import { KMSClient, GetPublicKeyCommand } from "@aws-sdk/client-kms"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { FunctionSelector, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import { domainSeparator, toBytes, type Hex, type PublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  CLAIM_FPC_GATE_NONE,
  bytes32ToFieldPair,
  gateSelector,
  padClaimFpcRails,
  parseClaimFpcPolicyManifest,
  serializeClaimFpcPolicyManifest,
  type ClaimFpcConfig,
  type ClaimFpcRail,
  type ClaimFpcRailPolicySpec,
} from "@obsidion/sdk"
import { PORTAL_CONSTANT_SECRET } from "@oxide/oxide-lib/oxide_constants.gen.js"
import {
  buildClaimFpcRailPolicy,
  type ClaimFpcPolicySurface,
  type ClaimFpcRailSpec,
} from "./claimFpcPolicy.js"
import { CLAIM_FPC_RAILS } from "./claimFpcRails.js"

/** The error of a required deploy input that is not set: the immutable config takes no default. */
function missingDeployInput(envVar: string, targetKnob: string): Error {
  return new Error(
    `${envVar} is required and has no default: set ${targetKnob} in targets/<target>.json, ` +
      `which run_contract_deployer.sh passes on, or export ${envVar} for a manual run`,
  )
}

/**
 * The L2 address that the NamePortal's attestations name, which the registration gate accepts.
 * Every ClaimFPC of one rollup takes the same one, so an account that registered against an
 * earlier ClaimFPC subscribes without a new L1 message.
 */
export async function claimFpcNamePortalRecipient(
  raw = process.env.CLAIM_FPC_NAME_PORTAL_RECIPIENT,
): Promise<AztecAddress> {
  if (!raw) {
    throw missingDeployInput("CLAIM_FPC_NAME_PORTAL_RECIPIENT", "claimFpcNamePortalRecipient")
  }
  const recipient = /^0x[0-9a-fA-F]{64}$/.test(raw) ? aztecAddressOrUndefined(raw) : undefined
  if (!recipient || recipient.isZero() || !(await recipient.isValid())) {
    throw new Error(
      `CLAIM_FPC_NAME_PORTAL_RECIPIENT must be a valid, nonzero Aztec address of 32 bytes, ` +
        `got "${raw}"`,
    )
  }
  return recipient
}

/** The address a 32-byte hex names, or undefined when it is not a field element. */
function aztecAddressOrUndefined(hex: string): AztecAddress | undefined {
  try {
    return AztecAddress.fromStringUnsafe(hex)
  } catch {
    return undefined
  }
}

/**
 * The latest NameClaim deadline the migration gate admits, as an L1 timestamp in seconds. It tells
 * the accounts of the previous generation from later ones, so a value in milliseconds would admit
 * every account to the migration rail.
 */
export function claimFpcMigrationClaimDeadline(
  raw = process.env.CLAIM_FPC_MIGRATION_CLAIM_DEADLINE,
): bigint {
  if (!raw) {
    throw missingDeployInput("CLAIM_FPC_MIGRATION_CLAIM_DEADLINE", "claimFpcMigrationClaimDeadline")
  }
  if (!/^[1-9][0-9]*$/.test(raw) || BigInt(raw) >= 1n << 32n) {
    throw new Error(
      `CLAIM_FPC_MIGRATION_CLAIM_DEADLINE must be an L1 timestamp in seconds, got "${raw}"`,
    )
  }
  return BigInt(raw)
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
 * reduced to their hex, plain objects key-sorted. Structural rather than field-by-field, so a new
 * config member is hashed without a change here.
 */
function canonicalConfigValue(value: unknown): unknown {
  if (typeof value === "bigint") return `bigint:${value}`
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) return value.map(canonicalConfigValue)
  if (typeof value === "object") {
    const hex = String(value)
    // Fr and AztecAddress stringify to 0x-hex; take that over their internal layout.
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
 * Fingerprint of the `configure` payload, published in the profile's claimFpc meta beside the
 * deployed address. Every term, cap and policy root of every rail is in it, with the addresses the
 * config binds, so two deployments with one hash sponsor the same thing.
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
  /** oxide NamePortal: the only L1 sender the registration gate's message may come from. */
  namePortal: Hex
  /** OxideAccountFactory: the CREATE2 deployer of user accounts. Its clone target is read on L1. */
  factory: Hex
  /** L1 chain id; part of the EIP-712 domain, so a wrong value silently rejects every claim. */
  chainId: number
  /** Uncompressed secp256k1 domain-owner key (0x04 || x || y). */
  domainOwnerPubKey: Hex
  /** The artifacts and addresses the rails' gates and leaves name on this deployment. */
  surface: ClaimFpcPolicySurface
  /** `claimFpcNamePortalRecipient`. */
  namePortalRecipient: AztecAddress
  /** `claimFpcMigrationClaimDeadline`. */
  migrationClaimDeadline: bigint
  /** The rails to configure; `CLAIM_FPC_RAILS` by default. */
  rails?: ClaimFpcRailSpec[]
}

/** `CLAIM_FPC_GATE_NONE` must stay no function's selector, or that function would become a gate. */
async function assertGateNoneIsFree(artifact: ContractArtifact): Promise<void> {
  for (const fn of artifact.functions) {
    const selector = await FunctionSelector.fromNameAndParameters(fn.name, fn.parameters)
    if (selector.toField().equals(new Fr(CLAIM_FPC_GATE_NONE))) {
      throw new Error(`ClaimFPC function "${fn.name}" has the selector reserved for GATE_NONE`)
    }
  }
}

/**
 * Builds the immutable `configure` payload: the NameClaim eligibility constants, the relay ledger
 * and one configured rail per spec, with the manifest that clients resolve those rails from.
 */
export async function buildClaimFpcConfig(inputs: ClaimFpcConfigInputs) {
  const { l1, registry, namePortal, factory, chainId, domainOwnerPubKey, surface } = inputs

  const implementation = (await l1.readContract({
    address: factory,
    abi: FACTORY_IMPLEMENTATION_ABI,
    functionName: "implementation",
  })) as Hex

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

  await assertGateNoneIsFree(surface.claimFpcArtifact)
  const configured: ClaimFpcRail[] = []
  const manifestRails: ClaimFpcRailPolicySpec[] = []
  for (const spec of inputs.rails ?? CLAIM_FPC_RAILS) {
    const policy = await buildClaimFpcRailPolicy(spec, surface)
    configured.push({
      gate_selector: (await gateSelector(surface.claimFpcArtifact, spec.gate)).toField(),
      policy_root: policy.root,
      allowance: spec.allowance,
      refill_period: spec.refillPeriod,
      max_aztec_per_gas: spec.maxAztecPerGas,
      max_priority_aztec_per_gas: spec.maxPriorityAztecPerGas,
      max_relay_tip: spec.maxRelayTip,
      max_latency_tip: spec.maxLatencyTip,
    })
    manifestRails.push({
      name: spec.name,
      gate: spec.gate,
      policy,
      allowance: spec.allowance,
      refillPeriod: spec.refillPeriod,
      maxAztecPerGas: spec.maxAztecPerGas,
      maxPriorityAztecPerGas: spec.maxPriorityAztecPerGas,
      maxRelayTip: spec.maxRelayTip,
      maxLatencyTip: spec.maxLatencyTip,
    })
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
    name_portal_recipient: inputs.namePortalRecipient,
    migration_claim_deadline: inputs.migrationClaimDeadline,
    relay_ledger: surface.relayLedger,
    rails: padClaimFpcRails(configured),
    // Oxide's FPC funders deposit through the FeeJuicePortal with this constant's hash, so `refuel`
    // must prove exactly this preimage.
    claim_secret: new Fr(PORTAL_CONSTANT_SECRET),
  }
  const policyManifest = serializeClaimFpcPolicyManifest(manifestRails)
  // Clients read the rails from this manifest, so a manifest the sdk refuses sponsors no one.
  await parseClaimFpcPolicyManifest(policyManifest)
  return { config, policyManifest }
}

export { loadOxideTupleForDeploy } from "./oxideEnv.js"

/**
 * The domain owner's PUBLIC key, in precedence order: an explicit pin, the domainOwner KMS key
 * itself (the tier's key-arn fact — GetPublicKey means the pubkey can never diverge from the key
 * the service signs with), a locally-held private key (sandbox, where the deploy script also owns
 * the signer), then the running account-service. A public key is not a secret — it is recoverable
 * from any signature the owner has produced.
 */
export async function resolveDomainOwnerPubKey(opts: { accountServiceUrl?: string }): Promise<Hex> {
  const pinned = process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY
  if (pinned) return pinned as Hex

  const kmsKeyArn = process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
  if (kmsKeyArn) return kmsPublicKey(kmsKeyArn)

  const privateKey = process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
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

/** GetPublicKey → uncompressed 0x04||x||y. An ECC_SECG_P256K1 SPKI ends with the 65-byte point. */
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

/**
 * `configure` is one-shot, so a live configured instance whose config differs from the intended
 * one cannot be fixed in place: the bridge's ClaimFPC seed salt (or the password) must move.
 * Keeping the stale config would record a fresh configHash beside an instance that lacks it.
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
    // Oxide owns the factory, so its manifest can move while this instance stays bound to the
    // factory it was configured with. Name both and the full roll.
    const asAddress = (value: unknown) => `0x${scalar(value).toString(16).padStart(40, "0")}`
    const factoryDetail = drifted.includes("factory_address")
      ? ` The manifest's factory is ${asAddress(intended.factory_address)} but this instance is ` +
        `bound to ${asAddress(onchain.factory_address)}; a factory move needs a coordinated ` +
        `roll — a fresh salt in the bridge's ClaimFPC seed, an FPC funder redeploy, and a new instance.`
      : ""
    throw new Error(
      `ClaimFPC at ${fpcAddress.toString()} is already configured and its config drifted ` +
        `(${drifted.join(
          ", ",
        )}) — configure is one-shot, so a new config needs a fresh instance: bump the salt in the bridge's ClaimFPC seed (packages/tooling/l1-deployer/environments/deployments/seeds/<env>/claim-fpcs/).` +
        factoryDetail,
    )
  }
}
