/**
 * Schnorr auth utilities for tag registration and updates.
 *
 * Uses @aztec/foundation's Schnorr (backed by BarretenbergSync WASM)
 * with a dedicated domain separator for tag auth.
 */

import { sha256 } from "@noble/hashes/sha256"
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { Fr } from "@aztec/foundation/curves/bn254"
import { Point } from "@aztec/foundation/curves/grumpkin"
import type { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"

// ── Constants ───────────────────────────────────────────────────────────────────

/**
 * Dedicated domain separator for tag auth — distinct from any Aztec DomainSeparator enum value.
 * ASCII for "OBSITAGA" (Obsidion Tag Auth).
 */
export const TAG_AUTH_SK = 0x4f425349_54414741n

// ── Key derivation ──────────────────────────────────────────────────────────────

export function deriveTagSigningKey(secretKey: Fr): GrumpkinScalar {
  return sha512ToGrumpkinScalar([secretKey, new Fr(TAG_AUTH_SK)])
}

// ── Message construction ────────────────────────────────────────────────────────

export function computeRegisterMessage(
  tag: string,
  l2Address: string,
  grumpkinPubKey: string,
): Buffer {
  const preimage = `OBSIDION_TAG_AUTH_V1:REGISTER:${tag}:${l2Address.toLowerCase()}:${grumpkinPubKey.toLowerCase()}`
  return Buffer.from(sha256(Buffer.from(preimage, "utf-8")))
}

export function computeUpdateMessage(oldTag: string, newTag: string, l2Address: string): Buffer {
  const preimage = `OBSIDION_TAG_AUTH_V1:UPDATE:${oldTag}:${newTag}:${l2Address.toLowerCase()}`
  return Buffer.from(sha256(Buffer.from(preimage, "utf-8")))
}

// ── Signature verification ──────────────────────────────────────────────────────

const schnorr = new Schnorr()

/**
 * Prepend 4-byte big-endian length prefix to match the mobile fork's Schnorr
 * implementation, which wraps messages as [numToInt32BE(msg.length) | msg]
 * before signing/verifying.
 */
function withLengthPrefix(msg: Uint8Array): Buffer {
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32BE(msg.length, 0)
  return Buffer.concat([prefix, msg])
}

export async function verifyTagSignature(
  msg: Buffer,
  pubKey: Point,
  sig: SchnorrSignature,
): Promise<boolean> {
  return schnorr.verifySignature(withLengthPrefix(msg), pubKey, sig)
}

// ── Warmup ──────────────────────────────────────────────────────────────────────

/**
 * Call once on server start to avoid cold-start latency on first request.
 */
export async function warmupBarretenberg(): Promise<void> {
  const dummyKey = deriveTagSigningKey(Fr.ZERO)
  await schnorr.computePublicKey(dummyKey)
}

// Re-export for direct use in routes and tests
export { Schnorr, SchnorrSignature }
