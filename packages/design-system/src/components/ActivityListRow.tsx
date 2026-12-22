import type { ReactNode } from "react"
import { GradientInitialAvatar } from "./Avatars"
import { Spinner } from "./Effects"
import { Icon } from "./Icon"
import { StatusBadge, type StatusBadgeStyle } from "./StatusPill"

export interface TransactionRowAction {
  title: string
  actionStyle?: "neutral" | "gradient"
  icon?: string
  isLoading?: boolean
  isDisabled?: boolean
  onClick?: () => void
}

export interface ActivityListRowProps {
  counterparty: string
  counterpartyBadge?: string
  timestamp: string
  amount: string
  amountMuted?: boolean
  statusLabel?: StatusLabel
  avatar?: ReactNode
  avatarIcon?: string
  actions?: TransactionRowAction[]
  onClick?: () => void
  ariaLabel?: string
  className?: string
}

export const STATUS_STYLE = {
  "Failed": "failed",
  "Deposit failed": "failed",
  "Expired": "failed",
  "Needs recovery": "failed",
  "Money not sent": "failed",
  "Cancelled": "cancelled",
  "Recovered": "cancelled",
  "Reclaimed": "cancelled",
  "Refunded": "cancelled",
  "Owes you": "request",
  "You owe": "request",
  "Pending": "pending",
  "Releasing": "pending",
  "Moving to Savings": "pending",
  "Moving to Main Account": "pending",
  "Switching": "pending",
  "Delayed": "pending",
  "Swapping": "pending",
  "Waiting for approval": "pending",
  "Approved": "pending",
  "Waiting for deposit": "pending",
  "Receiving": "pending",
  "Arriving": "pending",
  "Updating balance": "pending",
  "Cancelling": "pending",
  "Reclaiming": "pending",
  "Recovering": "pending",
  "In progress": "pending",
  "Payment detected": "pending",
  "Migrated": "pending",
  "Unclaimed": "awaitingClaim",
  "Unpaid": "awaitingClaim",
  "Paid": "paid",
  "Claimed": "paid",
} as const satisfies Record<string, StatusBadgeStyle>

export type StatusLabel = keyof typeof STATUS_STYLE

export function statusBadgeStyle(label: string): StatusBadgeStyle | undefined {
  return (STATUS_STYLE as Record<string, StatusBadgeStyle | undefined>)[label]
}

export function ActivityListRow({
  counterparty,
  counterpartyBadge,
  timestamp,
  amount,
  amountMuted = false,
  statusLabel,
  avatar,
  avatarIcon,
  actions = [],
  onClick,
  ariaLabel,
  className,
}: ActivityListRowProps) {
  const credit = amount.trim().startsWith("+")
  const badgeStyle = statusLabel ? statusBadgeStyle(statusLabel) : undefined
  const avatarNode =
    avatar ??
    (avatarIcon ? (
      <div className="zkm-avatar__disc zkm-activity-row__glyph">
        <Icon name={avatarIcon} size={20} />
      </div>
    ) : (
      <GradientInitialAvatar name={counterparty} size={40} />
    ))
  const top = (
    <>
      {avatarNode}
      <div className="zkm-activity-row__who">
        <div className="zkm-activity-row__name-line">
          <span
            className={
              counterparty.length > 8
                ? "zkm-activity-row__name zkm-activity-row__name--long"
                : "zkm-activity-row__name"
            }
          >
            {counterparty}
          </span>
          {counterpartyBadge && (
            <span className="zkm-activity-row__name-badge">{counterpartyBadge}</span>
          )}
        </div>
        <span className="zkm-activity-row__time">{timestamp}</span>
      </div>
      <div className="zkm-activity-row__right">
        <span
          className={
            amountMuted
              ? "zkm-activity-row__amount zkm-activity-row__amount--muted"
              : "zkm-activity-row__amount"
          }
          style={credit && !amountMuted ? { color: "var(--accent-green)" } : undefined}
        >
          {amount}
        </span>
        {statusLabel && badgeStyle && <StatusBadge label={statusLabel} badgeStyle={badgeStyle} />}
      </div>
    </>
  )
  return (
    <div className={["zkm-activity-row", className].filter(Boolean).join(" ")}>
      {onClick ? (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-activity-row__top"
          aria-label={ariaLabel}
          onClick={onClick}
        >
          {top}
        </button>
      ) : (
        <div className="zkm-activity-row__top">{top}</div>
      )}
      {actions.length > 0 && (
        <div className="zkm-activity-row__actions">
          {actions.map((a) => (
            <button
              key={a.title}
              type="button"
              className={`zkm-btn-reset zkm-pressable zkm-hover zkm-activity-action ${
                a.actionStyle === "gradient"
                  ? "zkm-gradient-button"
                  : "zkm-activity-action--neutral"
              }`}
              disabled={a.isLoading || a.isDisabled}
              aria-busy={a.isLoading || undefined}
              aria-label={a.isLoading ? a.title : undefined}
              onClick={a.onClick}
            >
              {a.isLoading ? (
                <Spinner size={16} color={a.actionStyle === "gradient" ? "#fff" : "var(--ink)"} />
              ) : (
                <>
                  {a.icon && <Icon name={a.icon} size={16} />}
                  {a.title}
                </>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
