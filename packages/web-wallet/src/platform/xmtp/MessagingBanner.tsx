import { useSyncExternalStore } from "react"
import { getXmtpUiState, subscribeXmtpUiState } from "./xmtpLifecycle"

const COPY: Partial<Record<string, string>> = {
  "another-tab": "Wallet open in another tab — messaging paused here",
  "unsupported": "Messaging isn't supported in this browser — contacts still work",
  "error": "Messaging couldn't start — it will retry when you return to this tab",
}

/** Messaging-state banner for the contacts surfaces. Renders nothing when leader / off. */
export function MessagingBanner() {
  const state = useSyncExternalStore(subscribeXmtpUiState, getXmtpUiState)
  const message = COPY[state]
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
