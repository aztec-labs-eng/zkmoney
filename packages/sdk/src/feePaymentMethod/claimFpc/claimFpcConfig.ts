/**
 * The config of a ClaimFPC. The contract's address commits to its hash, so nobody can change it. The
 * deployment publishes it as JSON (`ClaimFpcConfigJson`), and a wallet hands it to the contract through
 * `store_config`, which refuses a config that the address does not commit to.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { type ContractArtifact, encodeArguments } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { toBytes, type Address, type Hex } from "viem"
import { z } from "zod"

import { CLAIM_FPC_GATE_KINDS, type ClaimFpcGateKind } from "./claimSponsoredCall.js"

/** Mirrors claim_fpc's `MAX_RAILS`: rail slots one deployment can carry. */
export const CLAIM_FPC_MAX_RAILS = 4

/** What a rail grants and the most its relay requests may offer, in AZTEC base units. */
export interface ClaimFpcRailTerms {
  /** The AZTEC a user spends per refill period. */
  allowance: bigint
  /** Refill period in seconds (86400 for a daily rail). 0 never refills: a note pays for one batch. */
  refillPeriod: bigint
  maxAztecPerGas: bigint
  maxPriorityAztecPerGas: bigint
  maxRelayTip: bigint
  maxLatencyTip: bigint
  /** How long a relay request may stay runnable, in seconds. */
  maxRelayLifetime: bigint
  /** The FPC's relay balance that a relay request must leave, for the other rails. */
  minRelayBalance: bigint
  /** The most fee juice one batch can cost. */
  maxL2Fee: bigint
}

/** One function of an L1 contract. */
export interface L1Function {
  target: Address
  selector: Hex
}

/** One sponsorship offer of a deployment. */
export interface ClaimFpcRail extends ClaimFpcRailTerms {
  railId: number
  name: string
  gate: ClaimFpcGateKind
  /** The one L1 function the rail relays. Absent, it relays any L1 call. */
  relay?: L1Function
}

/** Mirror of the Noir `Rail`. */
export interface ClaimFpcRailSlot {
  /** Selector of the `#[only_self]` gate `subscribe` runs. Zero marks an empty slot. */
  gate_selector: Fr
  relay_target: EthAddress
  relay_selector: number
  allowance: bigint
  refill_period: bigint
  max_aztec_per_gas: bigint
  max_priority_aztec_per_gas: bigint
  max_relay_tip: bigint
  max_latency_tip: bigint
  max_relay_lifetime: bigint
  min_relay_balance: bigint
  max_l2_fee: bigint
}

/** Mirror of the Noir `Config`. */
export interface ClaimFpcConfig {
  domain_owner_pub_key_x_hi: Fr
  domain_owner_pub_key_x_lo: Fr
  domain_owner_pub_key_y_hi: Fr
  domain_owner_pub_key_y_lo: Fr
  registry_domain_separator_hi: Fr
  registry_domain_separator_lo: Fr
  factory_address: Fr
  implementation_address: Fr
  name_portal_address: Fr
  name_portal_recipient: AztecAddress
  migration_claim_deadline: bigint
  relay_ledger: AztecAddress
  /** Fixed-width slots. The index is the `rail_id`. */
  rails: ClaimFpcRailSlot[]
  claim_secret: Fr
}

const bytes = (size: number) =>
  z.string().regex(new RegExp(`^0x[0-9a-fA-F]{${2 * size}}$`), `must be ${size} bytes of 0x-hex`)

const nonzero = (schema: ReturnType<typeof bytes>) =>
  schema.refine((hex) => BigInt(hex) !== 0n, "must not be zero")

const l1Address = nonzero(bytes(20)).transform((hex) => hex as Address)

const isField = (hex: string) => BigInt(hex) < Fr.MODULUS

const field = bytes(32).refine(isField, "must be a field element").transform(Fr.fromHexString)

const l2Address = nonzero(bytes(32))
  .refine(isField, "must be a field element")
  .transform((hex) => AztecAddress.fromStringUnsafe(hex))

/** A decimal string: JSON has no bigint. */
const integer = (bits: number) =>
  z
    .string()
    .regex(/^(0|[1-9][0-9]*)$/, "must be a decimal string")
    .transform(BigInt)
    .refine((value) => value < 1n << BigInt(bits), `must fit u${bits}`)

const railSchema = z.object({
  /** What clients ask for the rail by. */
  name: z.string().min(1),
  gate: z.enum(CLAIM_FPC_GATE_KINDS),
  /** The gate function's selector, as the contract stores it. */
  gateSelector: nonzero(bytes(4)),
  relay: z
    .object({ target: l1Address, selector: bytes(4).transform((hex) => hex as Hex) })
    .optional(),
  allowance: integer(128),
  refillPeriod: integer(64),
  maxAztecPerGas: integer(128),
  maxPriorityAztecPerGas: integer(128),
  maxRelayTip: integer(128),
  maxLatencyTip: integer(128),
  maxRelayLifetime: integer(64),
  minRelayBalance: integer(128),
  maxL2Fee: integer(128),
})

const configSchema = z.object({
  /** Uncompressed: 0x04 || x || y. */
  domainOwnerPubKey: bytes(65).startsWith("0x04", "must be an uncompressed public key"),
  /** The EIP-712 domain separator of the NameRegistry. */
  registryDomainSeparator: bytes(32),
  accountFactory: l1Address,
  accountImplementation: l1Address,
  namePortal: l1Address,
  namePortalRecipient: l2Address,
  /** The latest NameClaim deadline the migration gate accepts, as an L1 timestamp. */
  migrationClaimDeadline: integer(64),
  relayLedger: l2Address,
  /** Lets anyone run `refuel`: the preimage of the secret hash on every fee juice deposit for the FPC. */
  claimSecret: field,
  /** The index is the `rail_id`. */
  rails: z
    .array(railSchema)
    .min(1)
    .max(CLAIM_FPC_MAX_RAILS)
    .refine(
      (rails) => new Set(rails.map(({ name }) => name)).size === rails.length,
      "rail names must be unique",
    ),
})

/** The fields that say which account an FPC sponsors. */
const identitySchema = configSchema.pick({
  accountFactory: true,
  accountImplementation: true,
  namePortal: true,
})

/** The config as a deployment publishes it, in its ClaimFPC record. */
export type ClaimFpcConfigJson = z.input<typeof configSchema>

export interface ParsedClaimFpcConfig {
  /** What the contract takes. */
  config: ClaimFpcConfig
  /** What clients resolve a rail's name against. */
  rails: ClaimFpcRail[]
}

function read<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw)
  if (parsed.success) return parsed.data
  const issues = parsed.error.issues.map(
    ({ path, message }) => `${path.join(".") || "config"}: ${message}`,
  )
  throw new Error(`invalid ClaimFPC config: ${issues.join("; ")}`)
}

/**
 * Which account a published config sponsors. It reads no other field, because a retired ClaimFPC
 * keeps the config of its own class, which can lack a field that a rail has now.
 */
export function parseClaimFpcIdentity(raw: unknown): z.output<typeof identitySchema> {
  return read(identitySchema, raw)
}

/** Reads a published config. It throws on anything the contract or this sdk has no use for. */
export function parseClaimFpcConfig(raw: unknown): ParsedClaimFpcConfig {
  const { rails, ...json } = read(configSchema, raw)
  const ownerKey = toBytes(json.domainOwnerPubKey)
  const [xHi, xLo] = bytes32ToFieldPair(ownerKey.slice(1, 33))
  const [yHi, yLo] = bytes32ToFieldPair(ownerKey.slice(33, 65))
  const [separatorHi, separatorLo] = bytes32ToFieldPair(toBytes(json.registryDomainSeparator))
  return {
    config: {
      domain_owner_pub_key_x_hi: xHi,
      domain_owner_pub_key_x_lo: xLo,
      domain_owner_pub_key_y_hi: yHi,
      domain_owner_pub_key_y_lo: yLo,
      registry_domain_separator_hi: separatorHi,
      registry_domain_separator_lo: separatorLo,
      factory_address: l1AddressField(json.accountFactory),
      implementation_address: l1AddressField(json.accountImplementation),
      name_portal_address: l1AddressField(json.namePortal),
      name_portal_recipient: json.namePortalRecipient,
      migration_claim_deadline: json.migrationClaimDeadline,
      relay_ledger: json.relayLedger,
      rails: Array.from({ length: CLAIM_FPC_MAX_RAILS }, (_, railId) => railSlot(rails[railId])),
      claim_secret: json.claimSecret,
    },
    rails: rails.map(({ gateSelector: _, ...rail }, railId) => ({ railId, ...rail })),
  }
}

/** What the contract stores for a rail. An absent one leaves its slot empty. */
function railSlot(rail: z.output<typeof railSchema> | undefined): ClaimFpcRailSlot {
  return {
    gate_selector: new Fr(BigInt(rail?.gateSelector ?? 0)),
    relay_target: rail?.relay ? EthAddress.fromString(rail.relay.target) : EthAddress.ZERO,
    relay_selector: Number(rail?.relay?.selector ?? 0),
    allowance: rail?.allowance ?? 0n,
    refill_period: rail?.refillPeriod ?? 0n,
    max_aztec_per_gas: rail?.maxAztecPerGas ?? 0n,
    max_priority_aztec_per_gas: rail?.maxPriorityAztecPerGas ?? 0n,
    max_relay_tip: rail?.maxRelayTip ?? 0n,
    max_latency_tip: rail?.maxLatencyTip ?? 0n,
    max_relay_lifetime: rail?.maxRelayLifetime ?? 0n,
    min_relay_balance: rail?.minRelayBalance ?? 0n,
    max_l2_fee: rail?.maxL2Fee ?? 0n,
  }
}

/** The `immutables_hash` of the ClaimFPC that runs with `config`: the Noir `Config::hash`. */
export function claimFpcConfigHash(
  artifact: ContractArtifact,
  config: ClaimFpcConfig,
): Promise<Fr> {
  const abi = artifact.functions.find(({ name }) => name === "store_config")
  if (!abi) throw new Error(`${artifact.name} artifact has no "store_config" function`)
  return poseidon2Hash(encodeArguments(abi, [config]))
}

/** The rail a client asks for, by name. A name this deployment does not offer is a deploy/client mismatch. */
export function railByName(rails: ClaimFpcRail[], name: string): ClaimFpcRail {
  const rail = rails.find((candidate) => candidate.name === name)
  if (!rail)
    throw new UnknownRailError(
      name,
      rails.map((r) => r.name),
    )
  return rail
}

/** A rail name the deployment does not declare: a client/deploy mismatch, not a failed read. */
export class UnknownRailError extends Error {
  constructor(readonly railName: string, offered: string[]) {
    super(
      `ClaimFPC has no rail named "${railName}" — this deployment offers ` +
        offered.map((n) => `"${n}"`).join(", "),
    )
    this.name = "UnknownRailError"
  }
}

const l1AddressField = (address: Address) => EthAddress.fromString(address).toField()

/** Splits a 32-byte value, which can exceed the field modulus, into its 16-byte halves. */
function bytes32ToFieldPair(value: Uint8Array): [Fr, Fr] {
  const half = (from: number) =>
    new Fr(BigInt(`0x${Buffer.from(value.slice(from, from + 16)).toString("hex")}`))
  return [half(0), half(16)]
}
