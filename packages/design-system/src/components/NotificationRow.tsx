import type { ReactNode } from "react"
import { Spinner } from "./Effects"
import { Icon } from "./Icon"

export interface NotificationRowProps {
  icon: string
  avatar?: ReactNode
  action?: ReactNode
  title: string
  description?: ReactNode
  detail?: ReactNode
  time?: string
  status?: "unread" | "pending"
  statusLabel?: string
  onOpen?: () => void
  chevron?: boolean
  onDismiss?: () => void
  dismissLabel?: string
}

export function NotificationRow({
  icon,
  avatar,
  action,
  title,
  description,
  detail,
  time,
  status,
  statusLabel,
  onOpen,
  chevron,
  onDismiss,
  dismissLabel,
}: NotificationRowProps) {
  const body = (
    <>
      {avatar ?? (
        <span className="zkm-avatar__disc zkm-on-brand zkm-notification-row__glyph">
          <Icon name={icon} size={18} />
        </span>
      )}
      <span className="zkm-notification-row__text">
        <span className="zkm-notification-row__title">{title}</span>
        {description && <span className="zkm-notification-row__desc">{description}</span>}
        {detail}
      </span>
      <span className="zkm-notification-row__meta">
        {time && <span className="zkm-notification-row__time">{time}</span>}
        {status === "pending" && (
          <span className="zkm-notification-row__status" aria-label={statusLabel}>
            <Spinner size={12} />
          </span>
        )}
        {status === "unread" && (
          <span className="zkm-notification-row__status" aria-label={statusLabel}>
            <span className="zkm-notification-row__dot" />
          </span>
        )}
        {chevron && onOpen && (
          <Icon name="chevron-right" size={16} className="zkm-notification-row__chevron" />
        )}
      </span>
    </>
  )
  return (
    <div
      className={["zkm-notification-row", onOpen && "zkm-hover"].filter(Boolean).join(" ")}
      role={onOpen ? undefined : "status"}
    >
      {onOpen ? (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-notification-row__open"
          onClick={onOpen}
        >
          {body}
        </button>
      ) : (
        <div className="zkm-notification-row__open">{body}</div>
      )}
      {action}
      {onDismiss && (
        <button
          type="button"
          aria-label={dismissLabel}
          className="zkm-btn-reset zkm-notification-row__dismiss"
          onClick={onDismiss}
        >
          <Icon name="x" size={14} strokeWidth={2.5} />
        </button>
      )}
    </div>
  )
}
