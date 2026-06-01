/**
 * Address-registration signing scheme ("scheme B" for the client-derived
 * odd-nonce stealth address registration endpoint).
 *
 * Distinct from `register.ts` (the ENS tag registration, domain
 * `OBSIDION_ENS_REGISTER:`). This binds a client-derived deposit address to the
 * user's spending key so the gateway can trust an odd-nonce address the client
 * allocated locally, then watch it for sweeps.
 *
 * The crypto primitives (build 65-byte r||s||v, recover-and-compare) are the
 * generic ones from `register.ts` — only the domain + message schema are new.
 * The mobile signer (`packages/mobile/wallet-mobile/src/utils/addressRegistrationAuth.ts`)
 * mirrors `computeAddressRegistrationMessageHash` byte-for-byte; parity of the
 * recovered pubkey is pinned by a shared test vector (see the unit tests).
 */

import { sha256 } from "@noble/hashes/sha2.js"

import {
  buildRegistrationSignature,
  verifyRegistrationSignature,
  type ValidationResult,
} from "./register.js"
import { secp256k1 } from "@noble/curves/secp256k1"

// ── Constants ──────────────────────────────────────────────────────────────────

/** Domain separator — MUST differ from `OBSIDION_ENS_REGISTER:` so an ENS
 *  registration signature can never be replayed as an address registration. */
export const ADDRESS_REGISTRATION_DOMAIN = "OBSIDION_STEALTH_ADDR_REGISTER:"

/** Replay window (seconds): a signed `timestamp` further than this from the
 *  server's clock is rejected (R-SEC1). The boundary is inclusive. */
export const ADDRESS_REGISTRATION_WINDOW_S = 300

// ── Message ─────────────────────────────────────────────────────────────────────

/**
 * The fields bound into the address-registration signature.
 *
 * `depositAddress` is lowercased into the preimage so a mixed-case address
 * produces the same hash on both sides (the gateway also re-derives and compares
 * case-insensitively). `addressNonce` and `timestamp` are serialized as decimal
 * strings — both sides must produce byte-identical preimages.
 */
export interface AddressRegistrationMessage {
  tag: string
  addressNonce: bigint
  depositAddress: string
  rollupId: string
  /** Unix timestamp in seconds. */
  timestamp: number
}

/** Build the exact preimage string both sides hash. Keep in lockstep with the
 *  mobile signer — any divergence breaks signature verification. */
export function serializeAddressRegistrationPreimage(msg: AddressRegistrationMessage): string {
  return (
    ADDRESS_REGISTRATION_DOMAIN +
    msg.tag +
    msg.addressNonce.toString() +
    msg.depositAddress.toLowerCase() +
    msg.rollupId +
    msg.timestamp.toString()
  )
}

/**
 * Compute the address-registration message hash.
 *
 * message = sha256(
 *   "OBSIDION_STEALTH_ADDR_REGISTER:" || tag || addressNonce || lower(depositAddress)
 *   || rollupId || timestamp
 * )
 */
export function computeAddressRegistrationMessageHash(msg: AddressRegistrationMessage): Uint8Array {
  return sha256(new TextEncoder().encode(serializeAddressRegistrationPreimage(msg)))
}

// ── Freshness ───────────────────────────────────────────────────────────────────

/**
 * Whether a signed `timestamp` (seconds) is within the replay window of the
 * server's current time. Symmetric (tolerates small clock skew either way);
 * the boundary (exactly `ADDRESS_REGISTRATION_WINDOW_S` away) is accepted.
 */
export function isAddressRegistrationTimestampFresh(
  timestamp: number,
  nowSeconds: number,
  windowSeconds: number = ADDRESS_REGISTRATION_WINDOW_S,
): boolean {
  return Math.abs(nowSeconds - timestamp) <= windowSeconds
}

// ── Sign / verify ────────────────────────────────────────────────────────────────

/**
 * Verify an address-registration signature against the resolved user's spending
 * public key. The caller MUST pass the key looked up from the user's stored
 * record — never a client-supplied key — so the signature proves control of the
 * registered tag's spending key (the cross-tag-squatting guard).
 */
export function verifyAddressRegistrationSignature(
  signature: string,
  messageHash: Uint8Array,
  expectedPublicKey: string,
): ValidationResult {
  return verifyRegistrationSignature(signature, messageHash, expectedPublicKey)
}

/**
 * Sign an address-registration message with a spending private key, producing a
 * 65-byte `r||s||v` hex signature. Reference/server-side counterpart to the
 * mobile signer; used by tests and any Node-side caller.
 */
export function signAddressRegistration(
  msg: AddressRegistrationMessage,
  privateKey: Uint8Array,
  expectedPublicKey: `0x${string}`,
): `0x${string}` {
  const messageHash = computeAddressRegistrationMessageHash(msg)
  return buildRegistrationSignature(secp256k1, messageHash, privateKey, expectedPublicKey)
}
