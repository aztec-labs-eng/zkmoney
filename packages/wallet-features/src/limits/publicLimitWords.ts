import { PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import { groupedCents } from "../groupedCents"

/** `$2,499.65` / `$2,500` / `<$0.01`: dollars with thousands separators, so an amount and the limit
 *  it is checked against read alike in the deposit and withdrawal sheets. */
export function usdFigureGrouped(display: string): string {
  const grouped = groupedCents(display)
  if (grouped === undefined) return display
  return grouped.startsWith("<") ? `<$${grouped.slice(1)}` : `$${grouped}`
}

/**
 * `$5,000`: the published per-operation limit, or `ceiling` where one takes its place: a verified
 * address's, a decimal display of a coin counted as $1.
 */
export function formatPublicLimit(ceiling?: string): string {
  return usdFigureGrouped(ceiling ?? String(PUBLIC_TX_LIMIT_USD))
}

export const DEPOSIT_LIMIT_BASIS = "sent, including fees"

/** Names the valuation the limit is checked with, so no `$` figure reads as a market price. */
export function nominalValuationNote(symbol: string): string {
  return `The limit counts 1 ${symbol} as $1. This is a fixed rate, not a market price.`
}

/** A deposit address's limit line, naming `ceiling` where one takes the published limit's place. */
export const depositLimitLine = (ceiling?: string): string =>
  `Deposit limit: ${formatPublicLimit(ceiling)} incl. fees`

/**
 * The limit in the words of the amount it counts. A fresh-address withdrawal is two burns, each its
 * own withdrawal under the limit.
 */
export const LIMIT_LINE: Record<"address" | "eachWithdrawal", string> = {
  eachWithdrawal: `Max per withdrawal: ${formatPublicLimit()} incl. fees`,
  address: depositLimitLine(),
}

export type LimitProblem = "public" | "protocol" | "valuation"
