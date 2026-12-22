import { PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import { groupedCents } from "../groupedCents"

export function usdFigureGrouped(display: string): string {
  const grouped = groupedCents(display)
  if (grouped === undefined) return display
  return grouped.startsWith("<") ? `<$${grouped.slice(1)}` : `$${grouped}`
}

export function formatPublicLimit(): string {
  return usdFigureGrouped(String(PUBLIC_TX_LIMIT_USD))
}

export const DEPOSIT_LIMIT_BASIS = "sent, including fees"

export function nominalValuationNote(symbol: string): string {
  return `The limit counts 1 ${symbol} as $1. This is a fixed rate, not a market price.`
}

export const LIMIT_LINE: Record<"address" | "eachWithdrawal", string> = {
  eachWithdrawal: `Max per withdrawal: ${formatPublicLimit()} incl. fees`,
  address: `Deposit limit: ${formatPublicLimit()} incl. fees`,
}

export type LimitProblem = "public" | "protocol" | "valuation"
