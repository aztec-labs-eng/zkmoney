/** The co-signer's secp256k1 signature as the Vault takes it (`k1_verify.nr`'s `Signature`). */
export interface VaultSignatureArg {
  r_lo: bigint
  r_hi: bigint
  s_lo: bigint
  s_hi: bigint
}

const MASK_128 = (1n << 128n) - 1n

const toBigInt = (value: string | bigint): bigint =>
  typeof value === "bigint" ? value : BigInt(value.startsWith("0x") ? value : `0x${value}`)

/** Splits 256-bit `r` and `s` into the 128-bit halves the contract compares. Each is hex or a bigint. */
export function vaultSignatureArg(sig: {
  r: string | bigint
  s: string | bigint
}): VaultSignatureArg {
  const r = toBigInt(sig.r)
  const s = toBigInt(sig.s)
  if (r >> 256n !== 0n || s >> 256n !== 0n) throw new Error("signature part is wider than 256 bits")
  return {
    r_lo: r & MASK_128,
    r_hi: r >> 128n,
    s_lo: s & MASK_128,
    s_hi: s >> 128n,
  }
}

/** A hex permit signature `r || s` (64 bytes) as its parts. */
export function splitCompactSignature(hex: string): { r: string; s: string } {
  const raw = hex.startsWith("0x") ? hex.slice(2) : hex
  if (raw.length !== 128) throw new Error("a compact signature has 64 bytes")
  return { r: raw.slice(0, 64), s: raw.slice(64) }
}
