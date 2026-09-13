import React, { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { WagmiProvider } from "wagmi"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "../../design-system/src/styles/styles.css"
import "./app.css"
import { App } from "./App"
import { prefetchEligibilityTree } from "./eligibility"
import { captureInviteParam } from "./invites"
import { captureTrafficSource } from "./lib/trafficSource"
import { preloadImages } from "./preloadImages"
import { wagmiAdapter } from "./wallet/config"
import { initializeCampaignRum, recordCampaignRumError } from "./lib/rum"

// Source first: it reads ?invite before captureInviteParam strips it.
captureTrafficSource()
captureInviteParam()
initializeCampaignRum()
preloadImages()
prefetchEligibilityTree()

const queryClient = new QueryClient()

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error?: Error }
> {
  state: { error?: Error } = {}

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    recordCampaignRumError(error)
  }

  render() {
    if (this.state.error) return <p>zk.money launch campaign failed to start.</p>
    return this.props.children
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RootErrorBoundary>
      <WagmiProvider config={wagmiAdapter.wagmiConfig}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </WagmiProvider>
    </RootErrorBoundary>
  </StrictMode>,
)
