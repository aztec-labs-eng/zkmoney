/**
 * Address-registration signing — mobile side.
 *
 * Signs a client-derived odd-nonce stealth deposit address with the user's
 * secp256k1 spending private key, proving control of the registered tag's
 * spending key when calling the gateway's `POST /register-address`.
 *
 * Mirrors the gateway verifier
 * (`packages/backend/ens-gateway/src/utils/registerAddress.ts`) byte-for-byte:
 * the preimage construction here MUST stay identical, or signatures won't
 * verify. Parity is pinned by a shared cross-suite vector in the unit tests of
 * both packages. Follows the existing `stealthAuth.ts` precedent (foundation
 * sha256 + instance `sig.recoverPublicKey`).
 */

import { sha256 } from "@aztec/foundation/crypto/sha256"
// @ts-ignore — subpath types not resolved by TS but works at runtime via Metro
import { secp256k1 } from "@noble/curves/secp256k1"
import { bigIntToBytes32 } from "@obsidion/l1-bridge"

/** Domain separator — MUST differ from `OBSIDION_ENS_REGISTER:`. */
export const ADDRESS_REGISTRATION_DOMAIN = "OBSIDION_STEALTH_ADDR_REGISTER:"

export interface AddressRegistrationMessage {
  tag: string
  addressNonce: bigint
  depositAddress: string
  rollupId: string
  /** Unix timestamp in seconds. */
  timestamp: number
}

/** Build the exact preimage both sides hash. Keep in lockstep with the gateway
 *  `serializeAddressRegistrationPreimage`. */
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

export function computeAddressRegistrationMessageHash(
  msg: AddressRegistrationMessage,
): Uint8Array {
  return sha256(Buffer.from(serializeAddressRegistrationPreimage(msg), "utf-8"))
}

/**
 * Sign an address-registration message, returning a 65-byte `r||s||v` hex
 * signature the gateway can recover the spending pubkey from.
 */
export function signAddressRegistration(
  privateKey: bigint,
  msg: AddressRegistrationMessage,
  expectedPublicKey: string,
): `0x${string}` {
  const messageHash = computeAddressRegistrationMessageHash(msg)
  const privKeyBytes = bigIntToBytes32(privateKey)
  const raw = secp256k1.sign(messageHash, privKeyBytes)

  const rHex = raw.r.toString(16).padStart(64, "0")
  const sHex = raw.s.toString(16).padStart(64, "0")

  // Determine the recovery bit by matching against the expected public key.
  const expectedPub = expectedPublicKey.toLowerCase().replace(/^0x/, "")
  let v = 0
  for (const recovery of [0, 1]) {
    const sig = new secp256k1.Signature(raw.r, raw.s).addRecoveryBit(recovery)
    const recovered = sig.recoverPublicKey(messageHash).toHex(true)
    if (recovered === expectedPub) {
      v = recovery
      break
    }
  }

  const vHex = v.toString(16).padStart(2, "0")
  return `0x${rHex}${sHex}${vHex}`
}
