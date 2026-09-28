import React from "react"
import { UNSUPPORTED_BROWSER_MESSAGE } from "@obsidion/passkey-web"
import { App } from "./App"
import type { WebBootConfig } from "./config/env"
import { getDesktopSettingsPath } from "./platform/desktopBridge"
import { WebLocksUnavailableError } from "./platform/storage/webLock"
import { isWalletOpenElsewhere } from "./platform/storage/walletStorage"
import { BootSplash } from "./ui/PxeBoot"

/** Account consumers mount only after configuration and session cleanup succeed. */
export function BootGate({ resolveBoot }: { resolveBoot: () => Promise<WebBootConfig> }) {
  const [boot, setBoot] = React.useState<WebBootConfig>()
  const [error, setError] = React.useState<Error>()
  const [attempt, setAttempt] = React.useState(0)
  const bootAttempt = React.useRef<Promise<WebBootConfig> | undefined>(undefined)

  React.useEffect(() => {
    let live = true
    // StrictMode's repeated effect shares the same cleanup and configuration attempt.
    void (bootAttempt.current ??= resolveBoot()).then(
      (resolved) => live && setBoot(resolved),
      (e: Error) => live && setError(e),
    )
    return () => {
      live = false
    }
  }, [attempt, resolveBoot])

  const retry = () => {
    bootAttempt.current = undefined
    setError(undefined)
    setAttempt((n) => n + 1)
  }
  // The screen's only way on, so it must be a comfortable tap.
  const retryButton = (
    <button onClick={retry} style={{ minHeight: 44, padding: "0 20px", fontSize: 16 }}>
      Retry
    </button>
  )

  if (error instanceof WebLocksUnavailableError) {
    return (
      <div role="alert" style={{ padding: 24 }}>
        <h1>Browser not supported</h1>
        <p>{UNSUPPORTED_BROWSER_MESSAGE}</p>
      </div>
    )
  }
  if (isWalletOpenElsewhere(error)) {
    return (
      <div role="alert" style={{ padding: 24 }}>
        <h1>zk.money is already open</h1>
        <p>zk.money runs in one tab at a time. Close the other tab, then retry.</p>
        {retryButton}
      </div>
    )
  }
  if (error) {
    const settingsPath = getDesktopSettingsPath()
    return (
      <div style={{ padding: 24, fontFamily: "monospace", color: "#f66" }}>
        <p>zk.money could not load its configuration:</p>
        <pre style={{ whiteSpace: "pre-wrap" }}>{error.message}</pre>
        {settingsPath && (
          <p>
            If zk.money's services are down, <a href={settingsPath}>Endpoint Settings</a> can point
            the wallet at other services or start it from the configuration it shipped with.
          </p>
        )}
        {retryButton}
      </div>
    )
  }
  if (!boot) {
    return <BootSplash />
  }
  return <App boot={boot} />
}
