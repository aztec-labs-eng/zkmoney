/**
 * Stealth key signing utilities for tag registration.
 *
 * Signs stealth key material (resolverPublicKey, resolverKeyNodeXpriv,
 * baseRecoveryPublicKey) with the user's secp256k1 resolver private key,
 * proving ownership of the stealth keys during tag registration.
 */

import { sha256 } from "@aztec/foundation/crypto/sha256"
// @ts-ignore — subpath types not resolved by TS but works at runtime via Metro
import { secp256k1 } from "@noble/curves/secp256k1"
import { bigIntToBytes32 } from "@obsidion/l1-bridge"

const REGISTRATION_DOMAIN = "OBSIDION_ENS_REGISTER:"

export function computeRegistrationMessageHash(
  username: string,
  resolverPublicKey: string,
  l2Address: string,
  resolverKeyNodeXpriv: string,
  baseRecoveryPublicKey?: string,
): Uint8Array {
  const preimage = `${REGISTRATION_DOMAIN}${username}${resolverPublicKey}${l2Address}${resolverKeyNodeXpriv}${baseRecoveryPublicKey ?? ""}`
  return sha256(Buffer.from(preimage, "utf-8"))
}

export function signWithSecp256k1(
  privateKey: bigint,
  messageHash: Uint8Array,
  expectedPublicKey: string,
): `0x${string}` {
  const privKeyBytes = bigIntToBytes32(privateKey)
  const raw = secp256k1.sign(messageHash, privKeyBytes)

  const rHex = raw.r.toString(16).padStart(64, "0")
  const sHex = raw.s.toString(16).padStart(64, "0")

  // Determine recovery bit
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
