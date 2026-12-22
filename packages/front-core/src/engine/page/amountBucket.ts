const AMOUNT_BUCKETS: [bigint, AmountRange][] = [
  [5n, "<5"],
  [10n, "<10"],
  [50n, "<50"],
  [100n, "<100"],
  [500n, "<500"],
  [1000n, "<1k"],
]

export type AmountRange = "<5" | "<10" | "<50" | "<100" | "<500" | "<1k" | ">=1k"

export function amountBucket(amount: bigint, decimals: number): AmountRange {
  const scale = 10n ** BigInt(decimals)
  for (const [threshold, label] of AMOUNT_BUCKETS) if (amount < threshold * scale) return label
  return ">=1k"
}

export function requestAmountBucket(amount: bigint, decimals: number): string {
  return amount > 0n ? amountBucket(amount, decimals) : "any"
}
