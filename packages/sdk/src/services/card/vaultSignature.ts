/** The co-signer's secp256k1 signature as the Vault takes it (`k1_verify.nr`'s `Signature`). */
export interface VaultSignatureArg {
  r_lo: bigint
  r_hi: bigint
  s_lo: bigint
  s_hi: bigint
}

const MASK_128 = (1n << 128n) - 1n

/** A bigint, a decimal string (the Card System's form) or a `0x` hex string. */
const toBigInt = (value: string | bigint): bigint => {
  if (typeof value === "bigint") return value
  if (!/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) throw new Error("signature part is not a number")
  return BigInt(value)
}

/** Splits 256-bit `r` and `s` into the 128-bit halves the contract compares. */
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

/** A hex signature `r || s` (64 bytes) as the two `0x` hex numbers. */
export function splitCompactSignature(hex: string): { r: string; s: string } {
  const raw = hex.startsWith("0x") ? hex.slice(2) : hex
  if (raw.length !== 128) throw new Error("a compact signature has 64 bytes")
  return { r: `0x${raw.slice(0, 64)}`, s: `0x${raw.slice(64)}` }
}
