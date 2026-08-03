/**
 * X's OAuth redirect target. Runs inside the sign-in popup, relays `code`/`state` to the window that
 * started the flow, and closes. It deliberately does no work of its own: the code is redeemed by the
 * opener, which holds the in-memory onboarding keys — redeeming it here would strand the session in
 * a window that is about to close.
 *
 * The relay goes through same-origin storage, not `window.opener`, which COOP leaves null here
 * (see `xAuthRelay`). The beacon runs until this window goes away, so an opener still waiting can
 * tell a closed popup from a slow one.
 */
import { useEffect, useState } from "react"
import { publishResult, startAliveBeacon } from "./xAuthRelay"

export function XCallbackScreen() {
  const [message, setMessage] = useState("Finishing sign-in…")

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const code = params.get("code") ?? undefined
    publishResult({
      code,
      state: params.get("state") ?? undefined,
      // X reports a refusal (or a cancelled consent) here rather than with a code.
      error: params.get("error") ?? (code ? undefined : "no authorization code"),
    })

    const stopBeacon = startAliveBeacon()
    window.close()
    // A browser that refuses to close a script-opened window leaves the user here; the opener has
    // the code either way, so this is only ever a cosmetic dead end.
    setMessage("Sign-in complete — you can close this window.")
    return stopBeacon
  }, [])

  return (
    <div style={{ padding: 24, textAlign: "center", color: "var(--text-secondary)" }}>
      {message}
    </div>
  )
}
