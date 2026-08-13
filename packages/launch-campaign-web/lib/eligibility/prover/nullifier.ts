// The eligibility nullifier: nullifier = Poseidon2(DOMAIN_SEPARATOR, sig). The circuit emits the
// same value as its public output, so the client can compute it up front and the server can use
// the submitted value directly once the proof verifies. It is derived from the (low-s normalized)
// wallet signature, so it is deterministic per signature and never reveals the address.

import { keccak256, stringToBytes, toHex, type Hex } from "viem"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { normalizeSignature } from "./signature"

// BN254 scalar field modulus (the field Poseidon2 operates over).
const FIELD_MODULUS = BigInt(
  "21888242871839275222246405745257275088548364400416034343698204186575808495617",
)

// Domain separator binds the nullifier to this app + purpose so a signature can't collide with a
// nullifier produced in another context. Mirrors the circuit's DOMAIN_SEPARATOR global.
export const DOMAIN_SEPARATOR =
  BigInt(keccak256(stringToBytes("zkmoney.eligibility.nullifier.v1"))) % FIELD_MODULUS

// Split a 0x byte string into big-endian field chunks. 16-byte (128-bit) chunks always fit under
// the field modulus; the 64-byte canonical signature -> 4.
function toFieldChunks(hex: Hex, bytesPerChunk = 16): bigint[] {
  const body = hex.slice(2)
  const chunks: bigint[] = []
  for (let i = 0; i < body.length; i += bytesPerChunk * 2) {
    chunks.push(BigInt("0x" + body.slice(i, i + bytesPerChunk * 2)))
  }
  return chunks
}

/** nullifier = Poseidon2(DOMAIN_SEPARATOR, sig). 32-byte hex field element. */
export function eligibilityNullifier(signature: Hex): Hex {
  const canonical = normalizeSignature(signature)
  const inputs = [DOMAIN_SEPARATOR, ...toFieldChunks(canonical)]
  return toHex(poseidon2Hash(inputs), { size: 32 })
}
