/**
 * Synthetic WebAuthn / P-256 helpers, forked from the oxide pin's
 * end-to-end/src/utils.ts (vendor/oxide/yarn-project/end-to-end). The account's
 * `_rawSignatureValidation` decodes a WebAuthn assertion; these build a valid one
 * over a UserOp challenge with a raw P-256 scalar, so the harness can sign UserOps
 * on-device-style without a real passkey.
 */

import { p256 } from "@noble/curves/p256"
import { createHash } from "node:crypto"
import { type Hex, bytesToHex, hexToBytes, keccak256, toBytes } from "viem"
import type { R1PublicKeyArg, WebAuthnAuthArg } from "@oxide/l1-contracts"

/** The P-256 curve order, for reducing label-derived scalars into the field. */
export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n

function sha256(data: Uint8Array): Buffer {
  return createHash("sha256").update(data).digest()
}

export function bytes32(value: bigint): Hex {
  return `0x${value.toString(16).padStart(64, "0")}`
}

/** A WebAuthn assertion over `challenge`, signed by the raw P-256 `privateKey`. */
export function webAuthnSign(privateKey: bigint, challenge: Hex): WebAuthnAuthArg {
  const clientDataJSON = `{"type":"webauthn.get","challenge":"${Buffer.from(
    hexToBytes(challenge),
  ).toString("base64url")}"}`
  const authenticatorData = bytesToHex(
    Buffer.concat([
      Buffer.from(hexToBytes(keccak256(toBytes("rpIdHash")))),
      Buffer.from([0x01]),
      Buffer.alloc(4),
    ]),
  )
  const messageHash = sha256(
    Buffer.concat([Buffer.from(hexToBytes(authenticatorData)), sha256(Buffer.from(clientDataJSON))]),
  )
  const signature = p256.sign(messageHash, privateKey, { lowS: true })

  return {
    r: bytes32(signature.r),
    s: bytes32(signature.s),
    challengeIndex: 23n,
    typeIndex: 1n,
    authenticatorData,
    clientDataJSON,
  }
}

/** The R-1 public key (qx, qy) for a raw P-256 scalar. */
export function p256R1Key(privateKey: bigint): R1PublicKeyArg {
  const publicKey = p256.getPublicKey(privateKey, false)
  return {
    qx: bytes32(BigInt(bytesToHex(publicKey.subarray(1, 33)))),
    qy: bytes32(BigInt(bytesToHex(publicKey.subarray(33, 65)))),
  }
}

/** Deterministically derives a non-zero scalar in [1, modulus) from a label. */
export function hashToScalar(label: string, modulus: bigint): bigint {
  const scalar = BigInt(keccak256(toBytes(label))) % modulus
  return scalar === 0n ? 1n : scalar
}
