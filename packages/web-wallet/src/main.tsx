import React from "react"
import ReactDOM from "react-dom/client"
import { App } from "./App"
import bakedProfile from "virtual:baked-config-profile"
import { resolveBootConfig, type WebBootConfig } from "./config/env"
import { BootSplash } from "./ui/PxeBoot"
import { demoScenario } from "./dev/demoFlag"
import { bindSessionFromPointers } from "./platform/storage/activeStorage"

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
 * Profile first, then the session binding, fixtures last: `seedDemo` reads `getConfig()`, which
 * exists only once `resolveBootConfig` has seeded it, and writes account-scoped keys, which need
 * the tab bound to a session. Every store the app builds afterwards writes under that binding.
 * Dev-only `?demo=<scenario>` lands before the first render, so every hook's first read sees a
 * populated wallet. `import.meta.env.DEV` is a build-time literal — production drops the branch
 * and the chunk behind it.
 */
async function resolveAndSeed(): Promise<WebBootConfig> {
  const resolved = await resolveBootConfig({ bakedProfile })
  // Bind this tab to the session the pointers name, once, before anything scoped is built.
  bindSessionFromPointers()
  const scenario = import.meta.env.DEV ? demoScenario() : null
  if (scenario) {
    const { seedDemo } = await import("./dev/seedDemo")
    await seedDemo(scenario)
  }
  return resolved
}

/**
 * Holds the app until the config resolves and `getConfig()` is seeded — the tree below reads it
 * synchronously. A failure here is a wallet that cannot know where to send funds, so it offers a
 * retry rather than mounting on defaults.
 */
function BootGate() {
  const [boot, setBoot] = React.useState<WebBootConfig>()
  const [error, setError] = React.useState<Error>()
  const [attempt, setAttempt] = React.useState(0)

  React.useEffect(() => {
    let live = true
    void (bootAttempt ??= resolveAndSeed()).then(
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
