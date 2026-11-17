/**
 * The notice under an amount over a per-operation limit: why it cannot go, and whether the wallet
 * can offer the largest amount that passes instead.
 */
import { PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import { groupedCents } from "../../../utils/groupedCents"

/** `$2,499.65` / `$2,500` / `<$0.01`: dollars with thousands separators, so an amount and the limit
 *  it is checked against read alike in the deposit and withdrawal sheets. */
export function usdFigureGrouped(display: string): string {
  const grouped = groupedCents(display)
  if (grouped === undefined) return display
  return grouped.startsWith("<") ? `<$${grouped.slice(1)}` : `$${grouped}`
}

/** `$5,000`: the published per-operation limit. */
export function formatPublicLimit(): string {
  return usdFigureGrouped(String(PUBLIC_TX_LIMIT_USD))
}

export type LimitProblem = "public" | "protocol" | "valuation"

export type LimitNoticeOperation = "deposit" | "withdrawal" | "move"

export const OVER_LIMIT = "Over the limit"
export const USE_MAXIMUM = "Use maximum"
export const maximumNow = (operation: string, maximum: string) =>
  `The most you can ${operation} right now is ${maximum}.`

const OPERATION_VERB: Record<LimitNoticeOperation, string> = {
  deposit: "deposit",
  withdrawal: "withdraw",
  move: "move",
}

export interface LimitNoticeView {
  /** Absent when no correction applies. */
  title?: string
  reason: string
  /** A Use maximum action applies. */
  useMaximum: boolean
}

export function limitNoticeView(input: {
  operation: LimitNoticeOperation
  problem: LimitProblem
  /** Display figure of the largest amount that passes; never the protocol ceiling itself. */
  maximum?: string
}): LimitNoticeView {
  const { operation, problem, maximum } = input
  if (problem === "valuation")
    return {
      reason: `This token can't be checked against the ${formatPublicLimit()} limit, so it can't be sent from here.`,
      useMaximum: false,
    }
  const reason = maximum
    ? maximumNow(OPERATION_VERB[operation], maximum)
    : problem === "public"
    ? `Over the ${formatPublicLimit()} limit`
    : `Over the network's maximum per ${operation}`
  return { title: OVER_LIMIT, reason, useMaximum: true }
}
