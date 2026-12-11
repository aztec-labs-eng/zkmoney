/** The coarse range an amount reports under in analytics: the exact amount never leaves the device. */

/** Ascending ladder; anything at or above the last threshold clamps to ">=1k". */
const AMOUNT_BUCKETS: [bigint, AmountRange][] = [
  [5n, "<5"],
  [10n, "<10"],
  [50n, "<50"],
  [100n, "<100"],
  [500n, "<500"],
  [1000n, "<1k"],
]

export type AmountRange = "<5" | "<10" | "<50" | "<100" | "<500" | "<1k" | ">=1k"

/** Compares in atomic units — an exact amount never becomes a float and never leaves the device. */
export function amountBucket(amount: bigint, decimals: number): AmountRange {
  const scale = 10n ** BigInt(decimals)
  for (const [threshold, label] of AMOUNT_BUCKETS) if (amount < threshold * scale) return label
  return ">=1k"
}

/** Bucket for a request's amount; 0 means an any-amount request link. */
export function requestAmountBucket(amount: bigint, decimals: number): string {
  return amount > 0n ? amountBucket(amount, decimals) : "any"
}

/** Bucket for an amount as a form or link shows it, in whole tokens; 0 means any amount. */
export function typedAmountBucket(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "any"
  return amountBucket(BigInt(Math.floor(amount)), 0)
}
