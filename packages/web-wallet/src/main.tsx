import React from "react"
import { createRoot } from "react-dom/client"
import { missingBrowserFeatures } from "./browserSupport"
import { prefetchProfile } from "./config/profilePrefetch"
import { captureInboundInvite } from "@obsidion/wallet-features/flows/invite/inboundInvite"
import { captureLanding, type Landing } from "./lib/trafficSource"
import { DESKTOP_SETTINGS_PATH } from "./platform/desktopBridge"
import { importOrReload } from "./platform/moduleDownload"
import { deviceStash } from "./platform/storage/rollupStorage"
import { RESET_PATH, ResetScreen } from "./ui/shell/ResetScreen"
import { UnsupportedBrowser } from "./ui/shell/UnsupportedBrowser"
import { FREEZES, isFrozen, reloadAtFreeze, showFreezePage } from "./upgradeFreeze"

// A separate chunk, so `/reset` still loads when the wallet's own modules fail. Loading it starts
// the wallet's boot, once per page.
const walletBoot = (landing: Landing) =>
  React.lazy(() =>
    importOrReload(() => import("./walletBoot")).then(({ startWalletBoot }) => ({
      default: startWalletBoot(landing),
    })),
  )
// The launcher's settings page, in its own chunk too. Spelled inline so every other build folds the
// check to false and drops the chunk.
const DesktopSettings =
  import.meta.env.VITE_DESKTOP_BUILD === "true"
    ? React.lazy(() => import("./desktopSettings"))
    : null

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
          {/* eslint-disable-next-line local/message-in-state -- ZKM-1895 */}
          <pre style={{ whiteSpace: "pre-wrap" }}>{this.state.error.message}</pre>
        </div>
      )
    }
    return this.props.children
  }
}

function startWallet() {
  const missing = missingBrowserFeatures()
  const WalletBoot = walletBoot(captureLanding())
  captureInboundInvite(deviceStash, window.location.href, Date.now())

  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <RootErrorBoundary>
        {location.pathname === RESET_PATH ? (
          <ResetScreen />
        ) : DesktopSettings && location.pathname === DESKTOP_SETTINGS_PATH ? (
          <React.Suspense fallback={null}>
            <DesktopSettings />
          </React.Suspense>
        ) : missing.length > 0 ? (
          <UnsupportedBrowser missing={missing} />
        ) : (
          <React.Suspense fallback={null}>
            <WalletBoot profileFetch={prefetchProfile()} />
          </React.Suspense>
        )}
      </RootErrorBoundary>
    </React.StrictMode>,
  )
}

if (FREEZES && isFrozen()) {
  void showFreezePage()
} else {
  if (FREEZES) reloadAtFreeze()
  startWallet()
}
