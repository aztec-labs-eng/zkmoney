import type { ChatMessage } from "@obsidion/front-core"
import { GradientInitialAvatar, Icon, avatarColors } from "@obsidion/web-ds"
import { bubbleViewOf } from "./contactChat"

/** Amount bubble for the contact payments chat: counterparty avatar + glass bubble, left (incoming)
 *  or right (outgoing). */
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
  /** Makes the bubble body clickable (outgoing request → detail modal); `actions` stay separate. */
  onOpen?: () => void
}) {
  const view = bubbleViewOf(message.role)
  const right = view.side === "right"
  const avatarName = right ? rightName : leftName
  const bubble = (
    <div
      className="ww-bubble"
      data-side={view.side}
      data-error={view.error || undefined}
      role={onOpen ? "button" : undefined}
      aria-label={onOpen ? "Request details" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      style={onOpen ? { cursor: "pointer" } : undefined}
      onClick={onOpen}
      onKeyDown={
        onOpen &&
        ((e) => {
          if (e.target !== e.currentTarget) return
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            onOpen()
          }
        })
      }
    >
      <span className="ww-bubble__pill" data-gold={view.gold || undefined}>
        {view.label}
        <Icon name={view.icon} size={12} color="currentColor" />
      </span>
      <span
        className="ww-bubble__amount"
        style={{ textDecoration: view.struck ? "line-through" : undefined }}
      >
        {view.request ? message.amount.replace(/^[+-]/, "") : message.amount}
      </span>
      {(!view.request || view.clockTime) && (
        <span className="ww-bubble__time" data-open={view.clockTime || undefined}>
          {view.clockTime && <Icon name="clock-outline" size={12} color="currentColor" />}
          {message.timeLabel}
          {view.confirmed && (
            <Icon name={right ? "double-check" : "check"} size={14} color="#2ecc71" />
          )}
        </span>
      )}
      {actions && actions.length > 0 && (
        <span className="ww-bubble__actions">
          {actions.map((a, i) => (
            <button
              key={a.label}
              type="button"
              className="zkm-btn-reset ww-bubble__btn"
              data-primary={i === actions.length - 1 || undefined}
              disabled={a.disabled}
              onClick={(e) => {
                e.stopPropagation()
                a.onClick()
              }}
            >
              {a.label}
            </button>
          ))}
        </span>
      )}
    </div>
  )
  return (
    <div className="ww-chat__row" data-side={view.side}>
      <GradientInitialAvatar name={avatarName} colors={avatarColors(avatarName)} size={40} />
      {message.explorerUrl ? (
        <a
          href={message.explorerUrl}
          target="_blank"
          rel="noreferrer"
          style={{ display: "contents", color: "inherit" }}
        >
          {bubble}
        </a>
      ) : (
        bubble
      )}
    </div>
  )
}
