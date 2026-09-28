import { PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"

/** `$2,499.65` / `$2,500` / `<$0.01`: dollars with thousands separators, so an amount and the limit
 *  it is checked against read alike in the deposit and withdrawal sheets. */
export function usdFigureGrouped(display: string): string {
  const n = Number(display)
  if (!Number.isFinite(n)) return display
  if (n > 0 && n < 0.005) return "<$0.01"
  const grouped = n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `$${grouped}`.replace(/\.00$/, "")
}

/** `$2,500`: the published per-operation limit. */
export function formatPublicLimit(): string {
  return usdFigureGrouped(String(PUBLIC_TX_LIMIT_USD))
}

export const DEPOSIT_LIMIT_BASIS = "sent, including fees"
export const WITHDRAWAL_LIMIT_BASIS = "taken from your balance, including fees"

/** Names the valuation the limit is checked with, so no `$` figure reads as a market price. */
export function nominalValuationNote(symbol: string): string {
  return `The limit counts 1 ${symbol} as $1. This is a fixed rate, not a market price.`
}

type Operation = "deposit" | "withdrawal"

/** Minimum and maximum, shown before anything is typed. */
export function OperationLimits({
  operation,
  minimum,
  symbol,
}: {
  operation: Operation
  minimum: string
  symbol: string
}) {
  const basis = operation === "deposit" ? DEPOSIT_LIMIT_BASIS : WITHDRAWAL_LIMIT_BASIS
  return (
    <div className="ww-deposit__facts" data-testid="operation-limits">
      <div className="ww-deposit__fact">
        <span>Minimum</span>
        <b>{minimum}</b>
      </div>
      <div className="ww-deposit__fact">
        <span>Maximum per {operation}</span>
        <b>{formatPublicLimit()}</b>
      </div>
      <p className="ww-limits__note">
        Maximum is the amount {basis}. {nominalValuationNote(symbol)}
      </p>
    </div>
  )
}

export type LimitProblem = "public" | "protocol" | "valuation"

/** Why an amount cannot go, next to the field, with the one correction the wallet can offer. */
export function LimitNotice({
  operation,
  problem,
  maximum,
  onUseMaximum,
}: {
  operation: Operation
  problem: LimitProblem
  /** Display figure of the largest amount that passes; never the protocol ceiling itself. */
  maximum?: string
  onUseMaximum?: () => void
}) {
  const plural = operation === "deposit" ? "deposits" : "withdrawals"
  const each =
    operation === "deposit"
      ? "Each one uses a new address and pays its own fee."
      : "Each one pays its own fee."
  const reason =
    problem === "valuation"
      ? `This token can't be checked against the ${formatPublicLimit()} limit, so it can't be sent from here.`
      : problem === "public"
      ? operation === "deposit"
        ? `Each deposit can send up to ${formatPublicLimit()}, including fees.`
        : `Each withdrawal can take up to ${formatPublicLimit()} from your balance, including fees.`
      : `This amount is over the network's maximum per ${operation}.`
  return (
    <div className="ww-limits__notice" role="alert" data-testid="limit-notice">
      <p>
        {reason}
        {problem !== "valuation" && ` To move more, make separate ${plural}. ${each}`}
      </p>
      {onUseMaximum && (
        <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={onUseMaximum}>
          {maximum ? `Use maximum (${maximum})` : "Use maximum"}
        </button>
      )}
    </div>
  )
}
