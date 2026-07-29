import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { Fr } from "@aztec/foundation/curves/bn254"

/** Length of the PasswordFPC's `str<31>` password argument. */
const PASSWORD_FIELD_BYTES = 31

/**
 * Mirror of the contract's `get_password_hash`, for callers that must supply the hash rather than
 * the password — the bootstrap deploy writes it through a public function, where plaintext would
 * be visible in calldata.
 *
 * Packing follows `FieldCompressedString::from_string`: the ABI encoder emits one field per
 * character and zero-fills to the declared length, and `field_from_bytes(.., big_endian = true)`
 * then reads those 31 bytes as one big-endian value.
 */
export async function computeFpcPasswordHash(password: string): Promise<Fr> {
  if (password.length > PASSWORD_FIELD_BYTES) {
    throw new Error(`password too long (${password.length}; max ${PASSWORD_FIELD_BYTES})`)
  }
  // 32 bytes so Fr.fromBuffer reads it big-endian; byte 0 stays zero, bytes 1..31 hold the string.
  const buf = Buffer.alloc(32)
  for (let i = 0; i < password.length; i++) {
    buf[i + 1] = password.charCodeAt(i)
  }
  return await poseidon2Hash([Fr.fromBuffer(buf)])
}
