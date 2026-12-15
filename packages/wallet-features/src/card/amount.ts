/**
 * A decimal string as token base units. Undefined when it is not a positive amount, or has more
 * decimals than the token. No float is involved.
 */
export function amountToBase(display: string, decimals: number): bigint | undefined {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(display.trim())
  if (!m) return undefined
  const frac = m[2] ?? ""
  if (frac.length > decimals) return undefined
  const base = BigInt(m[1] + frac.padEnd(decimals, "0"))
  return base > 0n ? base : undefined
}
