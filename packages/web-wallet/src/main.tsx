import React from "react"
import ReactDOM from "react-dom/client"
import { App } from "./App"
import { resolveBootConfig, resolveRegistryBootConfig, type WebBootConfig } from "./config/env"
import { BootSplash } from "./ui/PxeBoot"

// Design-system styles + the Sen brand font (source CSS; the vite alias maps the
// component imports to source too).
import "../../design-system/fonts/fonts.css"
import "../../design-system/src/styles/styles.css"
import "../../design-system/src/styles/cards-modals.css"

/**
 * Renders render-time failures (a config error in `createAppServices`, a
 * provider throw) as text instead of a white screen. Pre-DS on purpose — the
 * design system itself may be what failed to load.
 */
class RootErrorBoundary extends React.Component<{ children: React.ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 24, fontFamily: "monospace", color: "#f66" }}>
          <p>zk.money failed to start:</p>
          <pre style={{ whiteSpace: "pre-wrap" }}>{this.state.error.message}</pre>
        </div>
      )
    }
    return this.props.children
  }
}

/** One fetch per attempt: StrictMode invokes the effect below twice and both await this promise. */
let bootAttempt: Promise<WebBootConfig> | undefined

/**
 * Holds the app until the config resolves and `getConfig()` is seeded — the tree below reads it
 * synchronously. A failure here is a wallet that cannot know where to send funds, so it offers a
 * retry rather than mounting on defaults.
 */
function BootGate() {
  // Registry mode resolves without touching the network, so it mounts on the first commit exactly
  // as it did before the gate existed — no splash frame, no extra tick, and a config throw still
  // reaches the boundary above rather than this screen. Unsetting the URL reverts the boot
  // sequence too, not just the values.
  const [boot, setBoot] = React.useState<WebBootConfig | undefined>(resolveRegistryBootConfig)
  const [error, setError] = React.useState<Error>()
  const [attempt, setAttempt] = React.useState(0)

  React.useEffect(() => {
    if (boot && attempt === 0) return
    let live = true
    void (bootAttempt ??= resolveBootConfig()).then(
      (resolved) => live && setBoot(resolved),
      (e: Error) => live && setError(e),
    )
    return () => {
      live = false
    }
  }, [attempt])

  if (error)
    return (
      <div style={{ padding: 24, fontFamily: "monospace", color: "#f66" }}>
        <p>zk.money could not load its configuration:</p>
        <pre style={{ whiteSpace: "pre-wrap" }}>{error.message}</pre>
        <button
          onClick={() => {
            bootAttempt = undefined
            setError(undefined)
            setAttempt((n) => n + 1)
          }}
        >
          Retry
        </button>
      </div>
    )
  if (!boot)
    return (
      <div style={{ minHeight: "100dvh", display: "flex", flexDirection: "column" }}>
        <BootSplash />
      </div>
    )
  return <App boot={boot} />
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <BootGate />
    </RootErrorBoundary>
  </React.StrictMode>,
)
