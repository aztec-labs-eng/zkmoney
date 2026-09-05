/**
 * SIPA intent builders — the wallet-side wrappers over the vendored intent codec.
 *
 * Every SIPA commits to one word, `intentHash = keccak256(intentData)`, and its CREATE2
 * address commits to `(implementation, intentHash, plumbing)` where the implementation IS
 * the intent type (a `DepositSIPA` / `RegistrationSIPA` clone). `intentData` and any
 * `proofs` are revealed at sweep. The record encoders, the deploy/sweep/predict encoders,
 * and the payload frame all live in `@oxide/l1-contracts`; these builders assemble the
 * `(implementation, intentHash, intentData, proofs)` tuple one intent at a time and pack it
 * for the L2 broadcast.
 */

import type { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import type { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import type { Fr } from "@aztec/aztec.js/fields"
import {
  encodeDepositIntentData,
  encodeIntentPayload,
  encodeRegistrationIntentData,
  encodeRegistrationProofs,
  type DomainAuthArg,
  type RegistrationIntent,
  type SignedTermsArg,
} from "@oxide/l1-contracts"
import { packIntentPayload } from "@oxide/oxide-lib/intent_payload.js"
import { keccak256, toHex, type Abi, type Address, type Hex, type PublicClient } from "viem"
import type { SIPABroadcasterContract } from "@obsidion/contracts"

/** Where a rollup version's NEXT resolution is pointed, one slot per intent family. The blessed set
 *  itself is add-only and separate; these pointers move, and every generation deployed against a
 *  version overwrites them — so a SIPA already resolved is only derivable from the implementation
 *  its own generation published, never from a read here. */
const SIPA_IMPLEMENTATION_ABI = [
  { type: "function", name: "depositImplementationFor", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "registrationImplementationFor", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "address" }] },
] as const satisfies Abi

/**
 * An unset pointer reads as the zero address rather than reverting. Deriving over it yields an
 * address whose clone can never run code, so a deposit sent there is unreachable — every read
 * fails closed instead. Both oxide services check the same way.
 */
function requireBlessedImplementation(
  implementation: Address,
  family: string,
  rollupVersion: bigint,
): Address {
  if (/^0x0+$/i.test(implementation)) {
    throw new Error(
      `SIPAFactory has no ${family} implementation blessed for rollup version ${rollupVersion}`,
    )
  }
  return implementation
}

/** Read a rollup version's deposit implementation (`SIPAFactory.depositImplementationFor`). */
export async function readDepositSIPAImplementation(publicClient: PublicClient, sipaFactory: Address, rollupVersion: bigint): Promise<Address> {
  const implementation = (await publicClient.readContract({
    address: sipaFactory,
    abi: SIPA_IMPLEMENTATION_ABI,
    functionName: "depositImplementationFor",
    args: [rollupVersion],
  })) as Address
  return requireBlessedImplementation(implementation, "deposit", rollupVersion)
}

/** Read a rollup version's registration implementation (`SIPAFactory.registrationImplementationFor`). */
export async function readRegistrationSIPAImplementation(publicClient: PublicClient, sipaFactory: Address, rollupVersion: bigint): Promise<Address> {
  const implementation = (await publicClient.readContract({
    address: sipaFactory,
    abi: SIPA_IMPLEMENTATION_ABI,
    functionName: "registrationImplementationFor",
    args: [rollupVersion],
  })) as Address
  return requireBlessedImplementation(implementation, "registration", rollupVersion)
}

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

/**
 * The deposit intent: forward the whole balance to an L2 recipient, no fee, no side effect.
 * `implementation` is the rollup version's `SIPAFactory.depositImplementationFor`.
 */
export function buildDepositIntent(params: { implementation: Address; recipientCommitment: Hex }): SipaIntent {
  const intentData = encodeDepositIntentData(params.recipientCommitment)
  return { implementation: params.implementation, intentHash: keccak256(intentData), intentData, proofs: "0x" }
}

/**
 * The registration intent: register the identity record, fee to the beneficiary, remainder to the
 * owner. `implementation` is the rollup version's `SIPAFactory.registrationImplementationFor`.
 */
export function buildRegistrationIntent(params: {
  implementation: Address
  intent: RegistrationIntent
  consentSig: Hex
  domainAuth: DomainAuthArg
  signedTerms: SignedTermsArg
}): SipaIntent {
  const intentData = encodeRegistrationIntentData(params.intent)
  const proofs = encodeRegistrationProofs({
    consentSig: params.consentSig,
    domainAuth: params.domainAuth,
    signedTerms: params.signedTerms,
  })
  return { implementation: params.implementation, intentHash: keccak256(intentData), intentData, proofs }
}

/** Split a `bytes32` intentHash into the two big-endian u128 limbs the `SIPANote` carries. */
export function splitIntentHash(intentHash: Hex): { hi: bigint; lo: bigint } {
  const value = BigInt(intentHash)
  return { hi: value >> 128n, lo: value & ((1n << 128n) - 1n) }
}

/** Recombine the note's two big-endian u128 limbs back into the `bytes32` intentHash. */
export function joinIntentHash(hi: bigint, lo: bigint): Hex {
  return toHex((hi << 128n) | lo, { size: 32 })
}

/** The SIPA broadcast plumbing the recipient cannot otherwise derive, plus the built intent. */
export interface SipaBroadcastParams {
  recipient: AztecAddress
  /** The ECDH shared secret — the note's `shared_secret_salt`. */
  sharedSecretSalt: Fr
  implementation: EthAddress
  recoveryAddress: EthAddress
  /** Published for the relayer alongside the intent. Deployment config, not address preimage: the
   *  SIPA's four committed words hold neither, and the implementation bakes both in. */
  depositPool: EthAddress
  depositFeeStore: EthAddress
  resweepable: boolean
  intent: Pick<SipaIntent, "intentHash" | "intentData" | "proofs">
}

/**
 * Build the `SIPABroadcaster.broadcast_sipa_*` interaction: it inserts the recipient's discovery
 * `SIPANote` and publishes the opaque intent payload
 * (`packIntentPayload(encodeIntentPayload(intentData, proofs))`) in the enqueued public
 * call's args, which a relayer reads to sweep. The caller supplies the fee method and sends.
 *
 * The payload picks the tier: `packIntentPayload` zero-pads to the smallest `intent_payload`
 * capacity that fits and names the entrypoint to call (a deposit takes the small tier,
 * registration the large one). Every tier enqueues the same `sipa_broadcast_event()`, so a
 * relayer matches one selector whichever the client picked.
 */
export function buildSipaBroadcast(
  broadcaster: SIPABroadcasterContract,
  params: SipaBroadcastParams,
): ContractFunctionInteraction {
  const { hi, lo } = splitIntentHash(params.intent.intentHash)
  const payload = Buffer.from(encodeIntentPayload(params.intent.intentData, params.intent.proofs).slice(2), "hex")
  const { tier, bytesLen, fields } = packIntentPayload(payload)
  return broadcaster.methods[tier.method](
    params.recipient,
    params.sharedSecretSalt,
    hi,
    lo,
    params.implementation,
    params.recoveryAddress,
    params.depositPool,
    params.depositFeeStore,
    params.resweepable,
    bytesLen,
    fields,
  )
}

/** Re-exported so a caller names the intent/auth shapes the builders take from one import site. */
export type { RegistrationIntent, DomainAuthArg }
export type { RegistrationProofs, K1PointArg } from "@oxide/l1-contracts"
/** Re-exported so an out-of-workspace caller (the web wallet's registration broadcast) can assemble a
 *  registration intent's `proofs` without importing the vendored package directly. */
export { encodeRegistrationProofs } from "@oxide/l1-contracts"
