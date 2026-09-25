import React from "react"
import ReactDOM from "react-dom/client"
import { BootGate } from "./BootGate"
import bakedProfile from "virtual:baked-config-profile"
import { resolveCampaignUrl } from "./config/campaignUrl"
import { resolveBootConfig, type WebBootConfig } from "./config/env"
import { demoScenario } from "./dev/demoFlag"
import { discardIncompatiblePasskeyState } from "./platform/auth/discardIncompatiblePasskeyState"
import { visitorHomeUrl } from "./features/onboarding/visitorHome"

// Design-system styles + the Sen brand font (source CSS; the vite alias maps the
// component imports to source too).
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

/**
 * Profile first, fixtures last: `seedDemo` reads `getConfig()`, which exists only once
 * `resolveBootConfig` has seeded it, and writes account-scoped keys under the session pointers.
 * Dev-only `?demo=<scenario>` boots from the in-process demo profile, so it needs no config
 * service, then seeds before the first render so every hook's first read sees a populated wallet.
 * `import.meta.env.DEV` is a build-time literal — production drops the branch and the chunks
 * behind it.
 */
async function resolveAndSeed(): Promise<WebBootConfig> {
  const scenario = import.meta.env.DEV ? demoScenario() : null
  const resolved = scenario
    ? await resolveBootConfig((await import("./dev/demoProfile")).demoBootInput())
    : await resolveBootConfig({ bakedProfile })
  await discardIncompatiblePasskeyState(resolved.config.rpId)
  if (!scenario) return resolved
  const { seedDemo } = await import("./dev/seedDemo")
  // A refusal (this origin holds a real wallet) boots the real app from the real profile.
  return (await seedDemo(scenario)) ? resolved : resolveBootConfig({ bakedProfile })
}

async function start(): Promise<void> {
  const landing = await visitorHomeUrl(window.location, resolveCampaignUrl(import.meta.env))
  if (landing) {
    window.location.replace(landing)
    return
  }
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <RootErrorBoundary>
        <BootGate resolveBoot={resolveAndSeed} />
      </RootErrorBoundary>
    </React.StrictMode>,
  )
}

void start()
