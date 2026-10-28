import { useSyncExternalStore } from "react"
import { getXmtpUiState, subscribeXmtpUiState, XMTP_STATE_COPY } from "./xmtpLifecycle"

export const MESSAGING_STARTING_COPY = "Messaging is starting. Updates send once it's ready."

/**
 * Messaging-state banner. Renders nothing as leader; when off only where `starting` asks for it,
 * on the group and pot screens whose updates wait for messaging.
 */
export function MessagingBanner({ starting }: { starting?: boolean } = {}) {
  const state = useSyncExternalStore(subscribeXmtpUiState, getXmtpUiState)
  const message =
    XMTP_STATE_COPY[state] ?? (starting && state === "off" ? MESSAGING_STARTING_COPY : undefined)
  if (!message) return null
  return (
    <div
      role="status"
      style={{
        marginTop: 12,
        padding: "10px 14px",
        borderRadius: 12,
        background: "var(--surface-secondary, rgba(128,128,128,0.12))",
        color: "var(--text-secondary)",
        fontSize: 13,
      }}
    >
      {message}
    </div>
  )
}
