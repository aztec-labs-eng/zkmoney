import { BarretenbergSync } from "@aztec-foundation/bb.js"
import { BN254_FR_MODULUS } from "@obsidion/core/constants"
import { hexToBytes, keccak256, parseSignature, stringToBytes, type Hex } from "viem"

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

const DOMAIN =
  BigInt(keccak256(stringToBytes("zkmoney.eligibility.nullifier.v1"))) % BN254_FR_MODULUS

const word = (value: bigint) => Buffer.from(value.toString(16).padStart(64, "0"), "hex")

export async function signatureNullifier(signature: Hex): Promise<bigint> {
  const { r, s } = parseSignature(signature)
  const high = BigInt(s)
  const bytes = Buffer.concat([
    Buffer.from(hexToBytes(r, { size: 32 })),
    word(high > SECP256K1_N / 2n ? SECP256K1_N - high : high),
  ])
  const chunks = [0, 1, 2, 3].map((c) =>
    Buffer.concat([Buffer.alloc(16), bytes.subarray(c * 16, c * 16 + 16)]),
  )
  const api = await BarretenbergSync.initSingleton()
  const hash = api.poseidon2Hash({ inputs: [word(DOMAIN), ...chunks] }).hash
  return BigInt(`0x${Buffer.from(hash).toString("hex")}`)
}
