import { discardIncompatibleCampaignSession } from "./registration/campaignSession"
import { clearCompletionState, setJoined } from "./mocks"
import { StrictMode } from "react"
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
import { arrivedSignedOut, completeSignOut } from "./signedOut"
import { wagmiAdapter } from "./wallet/config"

// Source first: it reads ?invite before captureInviteParam strips it.
captureTrafficSource()
captureInviteParam()
preloadImages()
prefetchEligibilityTree()

if (discardIncompatibleCampaignSession()) {
  setJoined(false)
  clearCompletionState()
}

const queryClient = new QueryClient()

// The session the wallet asked us to end goes before the first paint: the shell reads the joined
// flag as it mounts, and a user-bearing screen must never flash for someone on their way out.
async function start() {
  if (arrivedSignedOut()) await completeSignOut()
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <WagmiProvider config={wagmiAdapter.wagmiConfig}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </WagmiProvider>
    </StrictMode>,
  )
}

void start()
