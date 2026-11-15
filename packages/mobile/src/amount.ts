/**
 * `$1,234.56` from whole base units, as the web wallet shows a balance: Main's token is a dollar
 * stablecoin. Floored to the cent, so the figure is never more than the account holds.
 */
export function dollars(atomic: string, decimals: number): string {
  // The power of ten is built from text: a build that lowers `**` to `Math.pow` breaks on a BigInt.
  const cents = (BigInt(atomic) * 100n) / BigInt(`1${"0".repeat(decimals)}`)
  const whole = String(cents / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `$${whole}.${String(cents % 100n).padStart(2, "0")}`
}
