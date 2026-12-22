import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import { InfoButton } from "../parts/InfoButton/InfoButton"
import { maximumNow, OVER_LIMIT, SHEET_TITLE } from "@obsidion/wallet-features/limits/limitsCopy"
import {
  formatPublicLimit,
  LIMIT_LINE,
  type LimitProblem,
} from "@obsidion/wallet-features/limits/publicLimitWords"
import "./aboutLimits.css"

type Operation = "deposit" | "withdrawal" | "move"

export function LimitLine({
  kind,
  info,
  testId = "limit-line",
}: {
  kind: keyof typeof LIMIT_LINE
  info?: ReactNode
  testId?: string
}) {
  return (
    <div className="ww-limit-line" data-testid={testId}>
      <span>{LIMIT_LINE[kind]}</span>
      {info}
    </div>
  )
}

export function LimitNotice({
  operation,
  problem,
  maximum,
  onUseMaximum,
  onAboutLimits,
}: {
  operation: Operation
  problem: LimitProblem
  maximum?: string
  onUseMaximum?: () => void
  onAboutLimits?: () => void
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
    ? `Over the ${formatPublicLimit()} limit`
    : `Over the network's maximum per ${operation}`
  return (
    <LimitReason
      title={OVER_LIMIT}
      reason={reason}
      onAboutLimits={onAboutLimits}
      action={onUseMaximum && { label: "Use maximum", onSelect: onUseMaximum }}
    />
  )
}

const OPERATION_VERB: Record<Operation, string> = {
  deposit: "deposit",
  withdrawal: "withdraw",
  move: "move",
}

export function LimitReason({
  title,
  reason,
  onAboutLimits,
  action,
}: {
  title?: string
  reason: string
  onAboutLimits?: () => void
  action?: { label: string; onSelect: () => void }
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
      {action && (
        <button
          type="button"
          className="zkm-btn-reset ww-deposit-sheet__check ww-limit-notice__action"
          data-testid="limit-notice-use-maximum"
          onClick={action.onSelect}
        >
          {action.label}
        </button>
      )}
    </div>
  )
}
