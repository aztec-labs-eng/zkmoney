export function tokenAmount(display: string, maxDecimals = 5): string {
  const n = Number(display)
  if (!Number.isFinite(n)) return display
  const smallest = 10 ** -maxDecimals
  if (n > 0 && n < smallest) return `<${smallest.toFixed(maxDecimals)}`
  return n.toLocaleString("en-US", { maximumFractionDigits: maxDecimals })
}
