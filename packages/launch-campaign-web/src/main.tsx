import { discardIncompatibleCampaignSession } from "./registration/campaignSession"
import { clearCompletionState, setJoined } from "./mocks"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { WagmiProvider } from "wagmi"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "../../design-system/src/styles/styles.css"
import "./app.css"
import { App } from "./App"
import { captureInviteParam } from "./invites"
import { captureEscapeArrival } from "./lib/escapeMark"
import { captureTrafficSource } from "./lib/trafficSource"
import { mountApp } from "./mountApp"
import { preloadImages } from "./preloadImages"
import { captureRemindersIntent } from "./reminders"
import { wagmiAdapter } from "./wallet/config"

// Source first: it reads ?invite before captureInviteParam strips it.
captureTrafficSource()
captureInviteParam()
captureEscapeArrival()
captureRemindersIntent()
preloadImages()

if (discardIncompatibleCampaignSession()) {
  setJoined(false)
  clearCompletionState()
}

const queryClient = new QueryClient()

void mountApp(
  createRoot(document.getElementById("root")!),
  <StrictMode>
    <WagmiProvider config={wagmiAdapter.wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
)
