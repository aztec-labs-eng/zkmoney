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
  actions?: { label: string; onClick: () => void }[]
  /** Makes the bubble clickable (outgoing request → detail modal). */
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
      style={onOpen ? { cursor: "pointer" } : undefined}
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
              onClick={a.onClick}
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
      ) : onOpen ? (
        <button
          type="button"
          className="zkm-btn-reset"
          style={{ display: "contents", textAlign: "inherit" }}
          onClick={onOpen}
        >
          {bubble}
        </button>
      ) : (
        bubble
      )}
    </div>
  )
}
