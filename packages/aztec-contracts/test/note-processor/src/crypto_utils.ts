import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import { GENERATOR_INDEX__SYMMETRIC_KEY, GENERATOR_INDEX__SYMMETRIC_KEY_2 } from "./constants.js"
import type { AesKeys } from "./types.js"

/**
 * Derives AES-128-CBC key material from an ECDH shared secret using Poseidon2.
 *
 * This function derives two sets of (key, IV) pairs for AES-128-CBC encryption:
 * - One pair for the message body
 * - One pair for the message header
 *
 * The derivation process uses Poseidon2 hashing with different domain separators
 * to generate cryptographically independent random values.
 *
 * Based on aes128.nr:147-155 (derive_aes_symmetric_key_and_iv_from_ecdh_shared_secret_using_poseidon2_unsafe)
 * and aes128.nr:48-126 (extract_many_close_to_uniformly_random_256_bits_from_ecdh_shared_secret_using_poseidon2_unsafe)
 *
 * @param sharedSecret - The ECDH shared secret point
 * @returns AES keys containing body and header key/IV pairs
 *
 * @remarks
 * This function is safe to use when the shared secret is derived from:
 * - A random ephemeral secret key (esk)
 * - An address secret key (which is itself derived from ivsk + poseidon2(stuff))
 * See the security discussion in aes128.nr:42-80 for details.
 */
export async function deriveAesKeysFromSharedSecret(sharedSecret: Point): Promise<AesKeys> {
  // We need to derive 2 pairs of (key, IV), each pair needs 256 bits (128-bit key + 128-bit IV)
  // So we need 2 * 256 = 512 bits total
  //
  // Strategy: For each pair (k=0 for body, k=1 for header):
  // 1. Hash shared secret with separator (k << 8) + GENERATOR_INDEX__SYMMETRIC_KEY
  // 2. Hash shared secret with separator (k << 8) + GENERATOR_INDEX__SYMMETRIC_KEY_2
  // 3. Extract last 16 bytes from each hash result (to avoid low-entropy first bytes)
  // 4. Concatenate to get 256 bits
  // 5. Split into 128-bit key and 128-bit IV

  // === Body key/IV (k = 0) ===
  const k0Shift = 0 << 8
  const separator1Body = k0Shift + GENERATOR_INDEX__SYMMETRIC_KEY
  const separator2Body = k0Shift + GENERATOR_INDEX__SYMMETRIC_KEY_2

  const rand1Body = await poseidon2HashWithSeparator(
    [sharedSecret.x, sharedSecret.y],
    separator1Body,
  )
  const rand2Body = await poseidon2HashWithSeparator(
    [sharedSecret.x, sharedSecret.y],
    separator2Body,
  )

  const rand1BodyBytes = rand1Body.toBuffer() // 32 bytes
  const rand2BodyBytes = rand2Body.toBuffer() // 32 bytes

  // Extract last 16 bytes from each (little end to avoid low-entropy big end)
  const firstHalfBody = rand1BodyBytes.subarray(16, 32)
  const secondHalfBody = rand2BodyBytes.subarray(16, 32)

  // Concatenate to get 256 bits
  const random256BitsBody = Buffer.concat([firstHalfBody, secondHalfBody])

  const bodySym = new Uint8Array(random256BitsBody.subarray(0, 16))
  const bodyIv = new Uint8Array(random256BitsBody.subarray(16, 32))

  // === Header key/IV (k = 1) ===
  const k1Shift = 1 << 8
  const separator1Header = k1Shift + GENERATOR_INDEX__SYMMETRIC_KEY
  const separator2Header = k1Shift + GENERATOR_INDEX__SYMMETRIC_KEY_2

  const rand1Header = await poseidon2HashWithSeparator(
    [sharedSecret.x, sharedSecret.y],
    separator1Header,
  )
  const rand2Header = await poseidon2HashWithSeparator(
    [sharedSecret.x, sharedSecret.y],
    separator2Header,
  )

  const rand1HeaderBytes = rand1Header.toBuffer()
  const rand2HeaderBytes = rand2Header.toBuffer()

  const firstHalfHeader = rand1HeaderBytes.subarray(16, 32)
  const secondHalfHeader = rand2HeaderBytes.subarray(16, 32)

  const random256BitsHeader = Buffer.concat([firstHalfHeader, secondHalfHeader])

  const headerSym = new Uint8Array(random256BitsHeader.subarray(0, 16))
  const headerIv = new Uint8Array(random256BitsHeader.subarray(16, 32))

  return {
    bodySym,
    bodyIv,
    headerSym,
    headerIv,
  }
}
