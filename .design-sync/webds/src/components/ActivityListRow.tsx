import type { ReactNode } from "react"
import { GradientInitialAvatar } from "./Avatars"
import { Icon } from "./Icon"
import { StatusBadge, type StatusBadgeStyle } from "./StatusPill"

export interface TransactionRowAction {
  title: string
  actionStyle?: "neutral" | "gradient"
  icon?: string
  onClick?: () => void
}

export interface ActivityListRowProps {
  counterparty: string
  counterpartyBadge?: string
  timestamp: string
  amount: string
  statusLabel?: string
  avatar?: ReactNode
  avatarIcon?: string
  actions?: TransactionRowAction[]
  className?: string
}

const STATUS_STYLE: Record<string, StatusBadgeStyle> = {
  Failed: "failed",
  Expired: "failed",
  Cancelled: "cancelled",
  Refunded: "cancelled",
  Replaced: "replaced",
  "Owes you": "request",
  "You owe": "request",
  Pending: "pending",
  Unclaimed: "awaitingClaim",
}

export function ActivityListRow({
  counterparty,
  counterpartyBadge,
  timestamp,
  amount,
  statusLabel,
  avatar,
  avatarIcon,
  actions = [],
  className,
}: ActivityListRowProps) {
  const credit = amount.trim().startsWith("+")
  const badgeStyle = statusLabel ? STATUS_STYLE[statusLabel] : undefined
  const avatarNode =
    avatar ??
    (avatarIcon ? (
      <div className="zkm-avatar__disc zkm-activity-row__glyph">
        <Icon name={avatarIcon} size={20} color="#fff" />
      </div>
    ) : (
      <GradientInitialAvatar name={counterparty} size={44} />
    ))
  return (
    <div className={["zkm-activity-row", className].filter(Boolean).join(" ")}>
      <div className="zkm-activity-row__top">
        {avatarNode}
        <div className="zkm-activity-row__who">
          <div className="zkm-activity-row__name-line">
            <span className="zkm-activity-row__name">{counterparty}</span>
            {counterpartyBadge && <span className="zkm-activity-row__name-badge">{counterpartyBadge}</span>}
          </div>
          <span className="zkm-activity-row__time">{timestamp}</span>
        </div>
        <div className="zkm-activity-row__right">
          <span className="zkm-activity-row__amount" style={credit ? { color: "var(--accent-green)" } : undefined}>
            {amount}
          </span>
          {statusLabel && badgeStyle && <StatusBadge label={statusLabel} badgeStyle={badgeStyle} />}
        </div>
      </div>
      {actions.length > 0 && (
        <div className="zkm-activity-row__actions">
          {actions.map((a) => (
            <button
              key={a.title}
              type="button"
              className={`zkm-btn-reset zkm-pressable zkm-activity-action zkm-activity-action--${a.actionStyle ?? "neutral"}`}
              onClick={a.onClick}
            >
              {a.icon && <Icon name={a.icon} size={16} />}
              {a.title}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
