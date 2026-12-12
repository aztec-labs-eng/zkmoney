/** A typed token amount as base units: `"12.5"` with 18 decimals is `12_500_000_000_000_000_000n`. */
export function parseTokenAmount(text: string, decimals: number): bigint | undefined {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text.trim())
  if (!match) return undefined
  const fraction = match[2] ?? ""
  if (fraction.length > decimals) return undefined
  const atomic = BigInt(match[1]! + fraction.padEnd(decimals, "0"))
  return atomic > 0n ? atomic : undefined
}
