import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import { CAPACITY_SHARED_NOTE, type FundingCapacityView } from "./fundingCapacity"

const TONE_ICON: Record<FundingCapacityView["tone"], string | undefined> = {
  ok: "check-circle",
  warn: "alert-triangle",
  blocked: "alert-circle",
  checking: undefined,
}

const checkedTime = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })

/**
 * Shared deposit capacity next to an amount or address: the current figure, when it was read, what it means for this
 * deposit, and the actions that can help. The status line is announced only when it changes.
 */
export function FundingCapacityPanel({
  view,
  onRetry,
  onUseAvailable,
  onAboutLimits,
  compact,
  detail,
}: {
  view: FundingCapacityView
  onRetry: () => void
  /** Editable amounts only; sets the amount to `view.availableAmount` when the user asks. */
  onUseAvailable?: (amount: string) => void
  onAboutLimits?: () => void
  compact?: boolean
  /** Route-specific line under the capacity row, such as the most to send to an address. */
  detail?: ReactNode
}) {
  const icon = TONE_ICON[view.tone]
  return (
    <section
      className={`ww-capacity ww-capacity--${view.tone}${compact ? " ww-capacity--compact" : ""}`}
      aria-label="Network capacity"
      data-testid="funding-capacity-panel"
    >
      <div className="ww-deposit__fact">
        <span>Network capacity</span>
        <b>{view.capacityText}</b>
      </div>
      {view.checkedAt !== undefined && (
        <p className="ww-limits__note">Last checked {checkedTime(view.checkedAt)}</p>
      )}
      {detail}
      <p className="ww-capacity__status" role="status" data-testid="funding-capacity-status">
        {view.statusText && (
          <>
            {icon && <Icon name={icon} size={14} />}
            <span>{view.statusText}</span>
          </>
        )}
      </p>
      {view.detailText && <p className="ww-limits__note">{view.detailText}</p>}
      <p className="ww-limits__note">{CAPACITY_SHARED_NOTE}</p>
      {(view.offerRetry || (view.availableAmount && onUseAvailable) || onAboutLimits) && (
        <div className="ww-capacity__actions">
          {view.offerRetry && (
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__link"
              onClick={onRetry}
              data-testid="funding-capacity-retry"
            >
              Check again
            </button>
          )}
          {view.availableAmount && onUseAvailable && (
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__link"
              onClick={() => onUseAvailable(view.availableAmount!)}
              data-testid="funding-capacity-use-available"
            >
              Use available amount
            </button>
          )}
          {onAboutLimits && (
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__link"
              onClick={onAboutLimits}
            >
              About limits
            </button>
          )}
        </div>
      )}
    </section>
  )
}
