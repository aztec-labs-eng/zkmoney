import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"

export const FPC_PASSWORD_MAX_LENGTH = 31

export async function computeFpcPasswordHash(password: string): Promise<Fr> {
  if (password.length > FPC_PASSWORD_MAX_LENGTH) {
    throw new Error(
      `FPC password must be at most ${FPC_PASSWORD_MAX_LENGTH} characters, got ${password.length}`,
    )
  }
  const packed = Buffer.alloc(Fr.SIZE_IN_BYTES)
  const chars = Buffer.from(password, "utf8")
  if (chars.length > FPC_PASSWORD_MAX_LENGTH) {
    throw new Error("FPC password must be ASCII: multi-byte characters exceed the declared width")
  }
  chars.copy(packed, Fr.SIZE_IN_BYTES - FPC_PASSWORD_MAX_LENGTH)
  return await poseidon2Hash([Fr.fromBuffer(packed)])
}
