import { BarretenbergSync } from "@aztec-foundation/bb.js"
import { BN254_FR_MODULUS } from "@obsidion/core/constants"
import { hexToBytes, keccak256, parseSignature, stringToBytes, type Hex } from "viem"

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

/** The eligibility circuit's `DOMAIN_SEPARATOR`. */
const DOMAIN =
  BigInt(keccak256(stringToBytes("zkmoney.eligibility.nullifier.v1"))) % BN254_FR_MODULUS

const word = (value: bigint) => Buffer.from(value.toString(16).padStart(64, "0"), "hex")

/**
 * The signature nullifier the eligibility circuit returns for a proof of `signature`, so the link
 * route can read what that proof spent. The circuit hashes the low-s form, which the wallet's prover
 * sends, so both forms of one signature give one nullifier.
 */
export async function signatureNullifier(signature: Hex): Promise<bigint> {
  const { r, s } = parseSignature(signature)
  const high = BigInt(s)
  const bytes = Buffer.concat([
    Buffer.from(hexToBytes(r, { size: 32 })),
    word(high > SECP256K1_N / 2n ? SECP256K1_N - high : high),
  ])
  // The circuit packs the 64 bytes into four 16-byte fields.
  const chunks = [0, 1, 2, 3].map((c) =>
    Buffer.concat([Buffer.alloc(16), bytes.subarray(c * 16, c * 16 + 16)]),
  )
  const api = await BarretenbergSync.initSingleton()
  const hash = api.poseidon2Hash({ inputs: [word(DOMAIN), ...chunks] }).hash
  return BigInt(`0x${Buffer.from(hash).toString("hex")}`)
}
