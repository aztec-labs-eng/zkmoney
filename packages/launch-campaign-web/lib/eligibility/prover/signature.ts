import { concatHex, parseSignature, toHex, type Hex } from "viem"

// secp256k1 group order; used to enforce a canonical low-s signature so the (r, s) / (r, n-s)
// malleability variants collapse to one value (and thus one nullifier).
const SECP256K1_N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141")
const HALF_N = SECP256K1_N / BigInt(2)

/** Normalize a signature to canonical low-s and return the 64-byte r||s. */
export function normalizeSignature(signature: Hex): Hex {
  const { r, s } = parseSignature(signature)
  let sBig = BigInt(s)
  if (sBig > HALF_N) sBig = SECP256K1_N - sBig
  return concatHex([r, toHex(sBig, { size: 32 })])
}
