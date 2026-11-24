import type { ReactNode } from "react"
import { Spinner } from "./Effects"
import { Icon } from "./Icon"

export interface NotificationRowProps {
  /** The glyph on the brand disc. */
  icon: string
  title: string
  /** The line under the title, as "$20.00 is back in your wallet". Wraps to three lines. */
  description?: ReactNode
  /** Anything under the description, such as a running send's tab line. */
  detail?: ReactNode
  /** When it happened, as "13 November, 09:00". */
  time?: string
  /** "unread" shows the green dot after the time, "pending" a spinner. */
  status?: "unread" | "pending"
  /** What the status says to a screen reader, as "Unread". */
  statusLabel?: string
  /** Opens what the notification is about; without it the row is a status line. */
  onOpen?: () => void
  /** Clears the notification; the button sits after the time and status. */
  onDismiss?: () => void
  /** The clear button's accessible name; required with `onDismiss`. */
  dismissLabel?: string
}

/**
 * One notification in the bell's panel (Figma 2685:43538): a 36px brand disc, the title over its
 * description, and the time with its status dot or spinner at the trailing edge, then the clear button.
 */
export function NotificationRow({
  icon,
  title,
  description,
  detail,
  time,
  status,
  statusLabel,
  onOpen,
  onDismiss,
  dismissLabel,
}: NotificationRowProps) {
  const body = (
    <>
      <span className="zkm-avatar__disc zkm-on-brand zkm-notification-row__glyph">
        <Icon name={icon} size={18} />
      </span>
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
          <span
            className="zkm-notification-row__status zkm-notification-row__dot"
            aria-label={statusLabel}
          />
        )}
      </span>
    </>
  )
  return (
    <div className="zkm-notification-row" role={onOpen ? undefined : "status"}>
      {onOpen ? (
        <button type="button" className="zkm-btn-reset zkm-notification-row__open" onClick={onOpen}>
          {body}
        </button>
      ) : (
        <div className="zkm-notification-row__open">{body}</div>
      )}
      {onDismiss ? (
        <button
          type="button"
          aria-label={dismissLabel}
          className="zkm-btn-reset zkm-notification-row__dismiss"
          onClick={onDismiss}
        >
          <Icon name="x" size={14} strokeWidth={2.5} />
        </button>
      ) : (
        <span className="zkm-notification-row__dismiss-slot" aria-hidden />
      )}
    </div>
  )
}
