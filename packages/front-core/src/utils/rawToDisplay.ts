/**
 * Convert a raw integer amount (string) into a human-readable display number.
 * Returns 0 for malformed input rather than throwing — by the time this runs
 * the value has typically already passed verifier-side validation, but we
 * keep the defensive guard so notification builders never crash.
 */
export function rawToDisplay(rawAmount: string, decimals: number): number {
  let raw: bigint
  try {
    raw = BigInt(rawAmount)
  } catch {
    return 0
  }
  if (decimals <= 0) return Number(raw)
  const divisor = 10n ** BigInt(decimals)
  const whole = raw / divisor
  const remainder = raw % divisor
  return Number(whole) + Number(remainder) / Number(divisor)
}
