import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import { InfoButton } from "../parts/InfoButton/InfoButton"
import { maximumNow, OVER_LIMIT, SHEET_TITLE } from "@obsidion/wallet-features/limits/limitsCopy"
import {
  formatPublicLimit,
  LIMIT_LINE,
  type LimitProblem,
} from "@obsidion/wallet-features/limits/publicLimitWords"
import { fmt } from "../../lib/fmt"
import "./aboutLimits.css"

type Operation = "deposit" | "withdrawal" | "move"

/**
 * One compact limit row. `ceiling` is a verified limit in the published one's place, as
 * `formatPublicLimit` takes it. `info` is the button beside it.
 */
export function LimitLine({
  kind,
  ceiling,
  info,
  testId = "limit-line",
}: {
  kind: keyof typeof LIMIT_LINE
  ceiling?: string
  info?: ReactNode
  testId?: string
}) {
  return (
    <div className="ww-limit-line" data-testid={testId}>
      <span>{fmt(LIMIT_LINE[kind], { limit: formatPublicLimit(ceiling) })}</span>
      {info}
    </div>
  )
}

/** Why an amount cannot go, next to the field, with the one correction the wallet can offer. */
export function LimitNotice({
  operation,
  problem,
  ceiling,
  maximum,
  onUseMaximum,
  onAboutLimits,
  extra,
}: {
  operation: Operation
  problem: LimitProblem
  /** A verified limit in the published one's place, as `formatPublicLimit` takes it. */
  ceiling?: string
  /** Display figure of the largest amount that passes; never the protocol ceiling itself. */
  maximum?: string
  onUseMaximum?: () => void
  onAboutLimits?: () => void
  /** Another action, under "Use maximum". */
  extra?: ReactNode
}) {
  if (problem === "valuation")
    return (
      <LimitReason
        reason={`This token can't be checked against the ${formatPublicLimit()} limit, so it can't be sent from here.`}
      />
    )
  const reason = maximum
    ? maximumNow(OPERATION_VERB[operation], maximum)
    : problem === "public"
    ? `Over the ${formatPublicLimit(ceiling)} limit`
    : `Over the network's maximum per ${operation}`
  return (
    <LimitReason
      title={OVER_LIMIT}
      reason={reason}
      onAboutLimits={onAboutLimits}
      action={onUseMaximum && { label: "Use maximum", onSelect: onUseMaximum }}
      extra={extra}
    />
  )
}

const OPERATION_VERB: Record<Operation, string> = {
  deposit: "deposit",
  withdrawal: "withdraw",
  move: "move",
}

/** One blocking reason, with the action that resolves it when there is one. */
export function LimitReason({
  title,
  reason,
  onAboutLimits,
  action,
  extra,
}: {
  title?: string
  reason: string
  /** Opens the About limits sheet from an info icon after the title. */
  onAboutLimits?: () => void
  action?: { label: string; onSelect: () => void }
  /** Another action, under `action`. */
  extra?: ReactNode
}) {
  return (
    <div className="ww-limit-notice" role="alert" data-testid="limit-notice">
      <Icon name="alert-triangle" size={16} className="ww-limit-notice__icon" />
      <div className="ww-limit-notice__text">
        {title && (
          <p className="ww-limit-notice__title">
            {title}
            {onAboutLimits && (
              <InfoButton
                label={SHEET_TITLE}
                testId="limit-notice-about"
                outline
                onClick={onAboutLimits}
              />
            )}
          </p>
        )}
        <p className="ww-limit-notice__body">{reason}</p>
      </div>
      <div className="ww-limit-notice__actions">
        {action && (
          <button
            type="button"
            className="zkm-btn-reset ww-deposit-sheet__check"
            data-testid="limit-notice-use-maximum"
            onClick={action.onSelect}
          >
            {action.label}
          </button>
        )}
        {extra}
      </div>
    </div>
  )
}
