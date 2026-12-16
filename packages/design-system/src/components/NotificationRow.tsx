import type { ReactNode } from "react"
import { Spinner } from "./Effects"
import { Icon } from "./Icon"

export interface NotificationRowProps {
  /** The glyph on the accent disc. */
  icon: string
  /** In the disc's place, such as the avatar of the person the notification is about. */
  avatar?: ReactNode
  /** A button of its own after the row, such as "Pay" on a share still owed. */
  action?: ReactNode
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
  /** Ends an openable row with a chevron, for one that opens a page, such as where money landed. */
  chevron?: boolean
  /**
   * A finished row with no chevron: a small check takes the chevron's place. It may still open a
   * detail.
   */
  done?: boolean
  /** Clears the notification; the button shows over the status dot while the pointer is on it. */
  onDismiss?: () => void
  /** The clear button's accessible name; required with `onDismiss`. */
  dismissLabel?: string
}

/**
 * One notification in the bell's panel (Figma 2685:43538): a 36px accent disc, the title over its
 * description, and the time with its status dot or spinner at the trailing edge. An openable row
 * takes the pointer's hover fill and presses in; the clear button takes the dot's place while the
 * pointer is on it.
 */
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
  done,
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
        {done && !(chevron && onOpen) && (
          <Icon name="check" size={12} className="zkm-notification-row__done" />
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
