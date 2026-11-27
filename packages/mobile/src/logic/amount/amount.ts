// Built from text: a build that lowers `**` to `Math.pow` breaks on a BigInt.
const tenTo = (power: number) => BigInt(`1${"0".repeat(power)}`)

/** Whole base units in cents, floored, so a figure is never more than the account holds. */
function cents(atomic: string, decimals: number): bigint {
  return (BigInt(atomic) * 100n) / tenTo(decimals)
}

/** `$1234.57`: rounded half up to cents and ungrouped, as the web wallet's activity shows a figure. */
export function exactDollars(atomic: string, decimals: number): string {
  const value = BigInt(atomic)
  const value100 =
    decimals >= 2
      ? (value + tenTo(decimals - 2) / 2n) / tenTo(decimals - 2)
      : value * tenTo(2 - decimals)
  return `$${decimalText(value100)}`
}

/**
 * `$1,234.56` from whole base units, as the web wallet shows a balance: Main's token is a dollar
 * stablecoin.
 */
export function dollars(atomic: string, decimals: number): string {
  const value = cents(atomic, decimals)
  const whole = String(value / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `$${whole}.${String(value % 100n).padStart(2, "0")}`
}

/** A balance's figure in two, as the home page sets it: `$1,234` large and `.56` small after it. */
export function splitCents(figure: string): { whole: string; cents: string } {
  const point = figure.lastIndexOf(".")
  return { whole: figure.slice(0, point), cents: figure.slice(point) }
}

/** Cents as an amount field and the page take them: `1234.56`. */
export const decimalText = (value: bigint) =>
  `${value / 100n}.${String(value % 100n).padStart(2, "0")}`

/** `$0.11` for a fee of 0.1049: rounded up to the cent, so a fee never reads as less than it is. */
export const feeDollars = (atomic: string, decimals: number) =>
  dollars(String(BigInt(atomic) + tenTo(Math.max(decimals - 2, 0)) - 1n), decimals)

/** `1,234.56` of a coin, floored: what lands is never shown as more than it is. */
export const coinAmount = (atomic: string, decimals: number) => dollars(atomic, decimals).slice(1)

/** The balance as an amount field takes it, for MAX. */
export const maxAmount = (atomic: string, decimals: number) => decimalText(cents(atomic, decimals))
