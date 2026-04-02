/**
 * Poseidon2 hash matching Noir's poseidon2_hash_packed(data, data_len).
 *
 * Packs bytes into 31-byte little-endian field elements, then hashes with Poseidon2.
 * Uses @aztec/foundation's poseidon2Hash which calls bb-rn.js native Poseidon2.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"

/**
 * Replicate Noir's poseidon2_hash_packed(data, data_len).
 *
 * Packs bytes into 31-byte chunks as little-endian field elements:
 *   field_val = sum(data[i*31+j] * 256^j for j in 0..31)
 * Then computes Poseidon2::hash(fields, FIELDS_NEEDED).
 *
 * @param data - The full (possibly padded) byte array
 * @param dataLen - The actual data length (only bytes 0..dataLen are hashed)
 * @returns Fr field element matching the Noir circuit output
 */
export async function poseidon2HashPacked(data: Uint8Array, dataLen: number): Promise<Fr> {
  const FIELDS_NEEDED = Math.ceil(data.length / 31)
  const fields: Fr[] = []

  for (let i = 0; i < FIELDS_NEEDED; i++) {
    let fieldVal = 0n
    for (let j = 0; j < 31; j++) {
      const byteIdx = i * 31 + j
      if (byteIdx < dataLen) {
        fieldVal += BigInt(data[byteIdx]) * 256n ** BigInt(j)
      }
    }
    fields.push(new Fr(fieldVal))
  }

  return poseidon2Hash(fields)
}
