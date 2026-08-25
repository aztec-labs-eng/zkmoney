import type { ChatMessage } from "@obsidion/front-core"
import { GradientInitialAvatar, Icon, avatarColors } from "@obsidion/web-ds"
import { splitModeInviteLine } from "../paylink/potDraft"
import { bubbleViewOf } from "./contactChat"

/** Amount bubble for the contact payments chat: counterparty avatar + glass bubble, left (incoming)
 *  or right (outgoing). The body is the control that opens the message's detail sheet; `actions`
 *  sit beside it as siblings, never inside it. Split-link messages (`invite`/`link`) ride the same
 *  rail with a honey-pot face; their Join/Decline/Open buttons come in via `actions`. A joined
 *  invite stays as a settled "Joined" bubble on both sides. */
export function ChatBubble({
  message,
  leftName,
  rightName,
  actions,
  onOpen,
}: {
  message: ChatMessage
  /** Avatar seed for incoming bubbles (the contact). */
  leftName: string
  /** Avatar seed for outgoing bubbles (the user). */
  rightName: string
  /** Open-request buttons, rendered left→right; the last one is the gradient primary. */
  actions?: { label: string; onClick: () => void; disabled?: boolean }[]
  onOpen: () => void
}) {
  const view = bubbleViewOf(message.role)
  const right = view.side === "right"
  const avatarName = right ? rightName : leftName
  const isPot = !!message.invite || !!message.link
  const joined = message.role === "request-accepted-in" || message.role === "request-accepted-out"
  const label = message.invite
    ? joined
      ? right
        ? `${leftName} joined`
        : "Joined"
      : right
      ? "Split link invite sent"
      : "Split link invite"
    : message.link
    ? "Split link"
    : view.label
  return (
    <div className="ww-chat__row" data-side={view.side}>
      <GradientInitialAvatar name={avatarName} colors={avatarColors(avatarName)} size={40} />
      <div className="ww-bubble" data-side={view.side} data-error={view.error || undefined}>
        <div
          className="ww-bubble__body"
          role="button"
          aria-label={view.request ? "Request details" : "Transaction details"}
          tabIndex={0}
          onClick={onOpen}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault()
              onOpen()
            }
          }}
        >
          <span
            className="ww-bubble__pill"
            data-gold={view.request || undefined}
            data-settled={view.settled || undefined}
          >
            {label}
            <Icon name={view.icon} size={12} color="currentColor" />
          </span>
          <span
            className="ww-bubble__amount"
            style={{ textDecoration: view.struck ? "line-through" : undefined }}
          >
            {isPot
              ? "🍯"
              : view.request || view.settled
              ? message.amount.replace(/^[+-]/, "")
              : message.amount}
          </span>
          {message.invite && (
            <span className="ww-bubble__time">
              {splitModeInviteLine(message.potMode, right ? "You" : leftName)}
            </span>
          )}
          {!view.request && !message.invite && (
            <span className="ww-bubble__time">
              {message.timeLabel}
              {view.confirmed && (
                <Icon name={right ? "double-check" : "check"} size={14} color="#2ecc71" />
              )}
            </span>
          )}
        </div>
        {actions && actions.length > 0 && (
          <span className="ww-bubble__actions">
            {actions.map((a, i) => (
              <button
                key={a.label}
                type="button"
                className="zkm-btn-reset ww-bubble__btn"
                data-primary={i === actions.length - 1 || undefined}
                disabled={a.disabled}
                onClick={a.onClick}
              >
                {a.label}
              </button>
            ))}
          </span>
        )}
      </div>
    </div>
  )
}
