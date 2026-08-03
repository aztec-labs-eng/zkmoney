import React from "react"
import ReactDOM from "react-dom/client"
import { App } from "./App"
import { analyticsOptions, analyticsToken } from "./lib/analytics"
import { PostHogProvider } from "@posthog/react"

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

function AnalyticsRoot({ children }: { children: React.ReactNode }) {
  if (!analyticsToken) return children
  return (
    <PostHogProvider apiKey={analyticsToken} options={analyticsOptions}>
      {children}
    </PostHogProvider>
  )
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AnalyticsRoot>
      <RootErrorBoundary>
        <App />
      </RootErrorBoundary>
    </AnalyticsRoot>
  </React.StrictMode>,
)
