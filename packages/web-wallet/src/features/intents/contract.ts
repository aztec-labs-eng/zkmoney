/**
 * THE shared interface mirror of the SIPA-intents lib (coordinator-ruled single source; A and B
 * import this file read-only, additions route through the coordinator to this lane). Every export
 * name and shape below is copied VERBATIM from `feat/sipa-intents-wallet` @ 3ff9903fe — the final
 * interface — so Phase 4 is a mechanical flip per symbol:
 *
 *   SipaIntent, buildDepositIntent, buildRegistrationIntent, buildSipaBroadcast,
 *   splitIntentHash, joinIntentHash, readDepositSIPAImplementation,
 *   readRegistrationSIPAImplementation           → @obsidion/sdk  (services/sipaIntents)
 *   SipaNote, fetchSipaNotes                     → @obsidion/sdk  (services/sipaClaim)
 *   SipaAddressInputs, computeSIPAAddress        → @obsidion/front-core (deposits/sipa/sipaAddress)
 *   SIPA_DERIVATION_SCHEME_V2, SipaDerivationScheme → @obsidion/front-core (SIPADepositStore)
 *   RegistrationRecord, DomainAuthArg            → @oxide/l1-contracts (via the sdk re-export)
 *
 * Pure, dependency-free pieces are implemented here so call sites run pre-flip (the limb math and
 * the registry getters); everything that needs the vendor codecs at the new pin is a TYPE mirror
 * (`Build*` / `ComputeSIPAAddress` / `FetchSipaNotes` function aliases) that call sites type
 * against behind a PHASE-4 marker.
 */

import type { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import type { Abi, Address, Hex, PublicClient } from "viem"
import type { RegistrationRecord as RegistrationRecordV1 } from "@obsidion/core/types"

// ── Derivation scheme (front-core SIPADepositStore) ─────────────────────────

/** The generic-intent SIPA derivation scheme (implementation + `intentHash` create2). */
export const SIPA_DERIVATION_SCHEME_V2 = "sipa-intents-v2"
export type SipaDerivationScheme = typeof SIPA_DERIVATION_SCHEME_V2

/** The stamp the lib writes on records it derives; absent = the pre-intents derivation. */
export interface SipaDerivationStamp {
  scheme: SipaDerivationScheme
}

// ── Intent builders (sdk services/sipaIntents) ──────────────────────────────

/** A built intent: what a SIPA commits to plus what the sweep reveals. */
export interface SipaIntent {
  /** The intent-type implementation each SIPA clones (`DepositSIPA` / `RegistrationSIPA`). */
  implementation: Address
  /** `keccak256(intentData)` — the single committed word, baked into the clone. */
  intentHash: Hex
  /** The abi-encoded intent record, re-hashed against `intentHash` at sweep. */
  intentData: Hex
  /** Non-committed data the intent's `_execute` consumes; `0x` for a deposit. */
  proofs: Hex
}

/** The on-chain `AccountRegistry.RegistrationRecord`, 8 fields — v1's seven plus the stealth
 *  recipient commitment (the deposit-routing hash, no longer a create2 word of its own). */
export interface RegistrationRecord extends RegistrationRecordV1 {
  recipientCommitment: Hex
}

/** Owned by `@oxide/l1-contracts` at the new vendor pin; opaque here — never guessed at. */
export type DomainAuthArg = unknown

export type BuildDepositIntent = (params: {
  implementation: Address
  /** The stealth recipient hash (`resolution.recipientHash`) — NOT a raw L2 address. */
  recipientCommitment: Hex
}) => SipaIntent

export type BuildRegistrationIntent = (params: {
  implementation: Address
  record: RegistrationRecord
  consentSig: Hex
  domainAuth: DomainAuthArg
  feeWaiver: DomainAuthArg
}) => SipaIntent

/** Split a `bytes32` intentHash into the two big-endian u128 limbs the `SIPANote` carries. */
export function splitIntentHash(intentHash: Hex): { hi: bigint; lo: bigint } {
  const value = BigInt(intentHash)
  return { hi: value >> 128n, lo: value & ((1n << 128n) - 1n) }
}

/** Recombine the note's two big-endian u128 limbs back into the `bytes32` intentHash. */
export function joinIntentHash(hi: bigint, lo: bigint): Hex {
  return `0x${((hi << 128n) | lo).toString(16).padStart(64, "0")}`
}

// ── Registry intent-type getters (sdk services/sipaIntents) ─────────────────

/** The Registry's per-intent implementation getters — deployment-constant per registry. */
const SIPA_IMPLEMENTATION_ABI = [
  {
    type: "function",
    name: "depositSIPAImplementation",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
  {
    type: "function",
    name: "registrationSIPAImplementation",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
] as const satisfies Abi

/** Read the deposit intent-type implementation (`Registry.depositSIPAImplementation()`). */
export async function readDepositSIPAImplementation(
  publicClient: PublicClient,
  accountRegistry: Address,
): Promise<Address> {
  return (await publicClient.readContract({
    address: accountRegistry,
    abi: SIPA_IMPLEMENTATION_ABI,
    functionName: "depositSIPAImplementation",
  })) as Address
}

/** Read the registration intent-type implementation (`Registry.registrationSIPAImplementation()`). */
export async function readRegistrationSIPAImplementation(
  publicClient: PublicClient,
  accountRegistry: Address,
): Promise<Address> {
  return (await publicClient.readContract({
    address: accountRegistry,
    abi: SIPA_IMPLEMENTATION_ABI,
    functionName: "registrationSIPAImplementation",
  })) as Address
}

// ── Broadcast (sdk services/sipaIntents) ────────────────────────────────────

/** The SIPA broadcast plumbing the recipient cannot otherwise derive, plus the built intent. */
export interface SipaBroadcastParams {
  recipient: AztecAddress
  /** The ECDH shared secret — the note's `shared_secret_salt`. */
  sharedSecretSalt: Fr
  implementation: EthAddress
  recoveryAddress: EthAddress
  depositPool: EthAddress
  depositFeeStore: EthAddress
  resweepable: boolean
  intent: Pick<SipaIntent, "intentHash" | "intentData" | "proofs">
}

/** `buildSipaBroadcast(broadcaster, params)` — the one generic `broadcast_sipa` interaction.
 *  The broadcaster contract type and return live with the sdk; opaque here. */
export type BuildSipaBroadcast = (broadcaster: unknown, params: SipaBroadcastParams) => unknown

// ── Discovery note (sdk services/sipaClaim) ─────────────────────────────────

/** A recipient's decoded `SIPANote`. */
export interface SipaNote {
  sharedSecretSalt: Fr
  resweepable: boolean
  /** `keccak256(intentData)`, recombined from the note's two big-endian u128 limbs. */
  intentHash: Hex
}

export type FetchSipaNotes = (broadcaster: unknown, recipient: AztecAddress) => Promise<SipaNote[]>

// ── Address derivation (front-core deposits/sipa/sipaAddress) ───────────────

export interface SipaAddressInputs {
  /** The CREATE2 deployer — the Registry. */
  registry: EthAddress
  /** The intent-type implementation the clone delegates to (deposit / registration impl). */
  implementation: EthAddress
  /** `keccak256(intentData)` — the single committed word, as its raw 32 bytes. */
  intentHash: Buffer
  recoveryAddress: EthAddress
  rollupVersion: bigint
  depositPool: EthAddress
  depositFeeStore: EthAddress
  /** Whether the SIPA may be swept more than once; part of the CREATE2 commitment. */
  resweepable: boolean
}

export type ComputeSIPAAddress = (inputs: SipaAddressInputs) => EthAddress
