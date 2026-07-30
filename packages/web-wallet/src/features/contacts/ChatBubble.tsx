import type { ChatMessage } from "@obsidion/front-core"
import { bubbleViewOf } from "./contactChat"

/** Amount bubble for the contact payments chat — left (received/request-in) or right (sent/request-out). */
export function ChatBubble({ message }: { message: ChatMessage }) {
  const view = bubbleViewOf(message.role)
  const bubble = (
    <div
      style={{
        maxWidth: "70%",
        padding: 12,
        borderRadius: 16,
        background: view.gradient ? "var(--gradient-brand)" : "rgba(255, 255, 255, 0.1)",
        display: "flex",
        flexDirection: "column",
        gap: 4,
        alignItems: view.side === "right" ? "flex-end" : "flex-start",
        textAlign: view.side === "right" ? "right" : "left",
      }}
    >
      <div style={{ fontSize: 11, color: view.gradient ? "#fff" : "var(--text-secondary)" }}>
        {view.label}
      </div>
      <div
        style={{
          fontSize: 18,
          fontWeight: 700,
          textDecoration: view.struck ? "line-through" : undefined,
        }}
      >
        {message.amount}
      </div>
      <div
        style={{
          fontSize: 11,
          color: view.gradient ? "rgba(255, 255, 255, 0.8)" : "var(--text-secondary)",
        }}
      >
        {message.timeLabel}
      </div>
    </div>
  )
  return (
    <div
      style={{
        display: "flex",
        justifyContent: view.side === "right" ? "flex-end" : "flex-start",
      }}
    >
      {message.explorerUrl ? (
        <a
          href={message.explorerUrl}
          target="_blank"
          rel="noreferrer"
          style={{ color: "inherit", textDecoration: "none", display: "contents" }}
        >
          {bubble}
        </a>
      ) : (
        bubble
      )}
    </div>
  )
}
