/**
 * X's OAuth redirect target. Runs inside the sign-in popup, relays `code`/`state` to the opener that
 * started the flow, and closes. It deliberately does no work of its own: the code is redeemed by the
 * opener, which holds the in-memory onboarding keys — redeeming it here would strand the session in
 * a window that is about to close.
 */
import { useEffect, useState } from "react"

export function XCallbackScreen() {
  const [message, setMessage] = useState("Finishing sign-in…")

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const payload = {
      source: "obsidion-x-callback" as const,
      code: params.get("code") ?? undefined,
      state: params.get("state") ?? undefined,
      // X reports a refusal (or a cancelled consent) here rather than with a code.
      error: params.get("error") ?? (params.get("code") ? undefined : "no authorization code"),
    }
    if (!window.opener) {
      setMessage("This page is only used during X sign-in. You can close it.")
      return
    }
    window.opener.postMessage(payload, window.location.origin)
    window.close()
    // A browser that refuses to close a script-opened window leaves the user here.
    setMessage("Sign-in complete — you can close this window.")
  }, [])

  return (
    <div style={{ padding: 24, textAlign: "center", color: "var(--text-secondary)" }}>{message}</div>
  )
}
