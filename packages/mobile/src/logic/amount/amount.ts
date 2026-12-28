import type { EngineBalance } from "@obsidion/mobile-engine/protocol"

// Built from text: a build that lowers `**` to `Math.pow` breaks on a BigInt.
const tenTo = (power: number) => BigInt(`1${"0".repeat(power)}`)

/** Whole base units in cents, floored, so a figure is never more than the account holds. */
export function cents(atomic: string, decimals: number): bigint {
  return (BigInt(atomic) * 100n) / tenTo(decimals)
}

/** A figure in dollars: whole base units over `decimals`, and whether it can still climb. */
export type Figure = Pick<EngineBalance, "atomic" | "decimals" | "complete">

/** `$1234.57`: rounded half up to cents and ungrouped, as the web wallet's activity shows a figure. */
export function exactDollars(atomic: string, decimals: number): string {
  const value = BigInt(atomic)
  const value100 =
    decimals >= 2
      ? (value + tenTo(decimals - 2) / 2n) / tenTo(decimals - 2)
      : value * tenTo(2 - decimals)
  return `$${decimalText(value100)}`
}

/** `1,234` from `1234`: whole dollars in groups of three. */
const thousands = (whole: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")

/** `$1,234.57` from `$1234.57`: a figure's whole dollars in groups of three, as the app shows them. */
export const grouped = (figure: string) => figure.replace(/\d+/, thousands)

/**
 * `$1,234.56` from whole base units, as the web wallet shows a balance: Main's token is a dollar
 * stablecoin.
 */
export function dollars(atomic: string, decimals: number): string {
  const value = cents(atomic, decimals)
  return `$${thousands(String(value / 100n))}.${String(value % 100n).padStart(2, "0")}`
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

/** `1,234.56` of a coin that is not the balance's, such as the USDC a withdrawal pays out, floored. */
export const coinAmount = (atomic: string, decimals: number) => dollars(atomic, decimals).slice(1)

/** The balance as an amount field takes it, for MAX. */
export const maxAmount = (atomic: string, decimals: number) => decimalText(cents(atomic, decimals))

/** Which way an amount's money moves the balance: out of it, or into it. */
export type Direction = "in" | "out"

/**
 * A figure that shows on its own, with the sign of the way its money moves the balance (Théo,
 * 2026-12-04): `-$25.00` for a send or a fee, `+$25.00` for money from another account. A pending,
 * failed or cancelled payment and an unpaid request keep the sign. A sign the figure had gives way to
 * its direction's. Words that are no figure, such as "Any amount", stay as they are. An amount inside
 * a sentence or a button, or in a field, takes none.
 */
export function signed(figure: string, direction: Direction): string {
  const bare = figure.replace(/^[+-]/, "")
  return /^\$?\d/.test(bare) ? (direction === "out" ? "-" : "+") + bare : figure
}
