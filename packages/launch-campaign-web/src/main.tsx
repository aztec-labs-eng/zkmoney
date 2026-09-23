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
import { captureTrafficSource } from "./lib/trafficSource"
import { preloadImages } from "./preloadImages"
import { SigningOutGate } from "./screens/SigningOut"
import { arrivedSignedOut } from "./signedOut"
import { wagmiAdapter } from "./wallet/config"

// Source first: it reads ?invite before captureInviteParam strips it.
captureTrafficSource()
captureInviteParam()
preloadImages()

if (discardIncompatibleCampaignSession()) {
  setJoined(false)
  clearCompletionState()
}

const queryClient = new QueryClient()
const root = createRoot(document.getElementById("root")!)

function mountApp() {
  root.render(
    <StrictMode>
      <WagmiProvider config={wagmiAdapter.wagmiConfig}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </WagmiProvider>
    </StrictMode>,
  )
}

// The session the wallet asked us to end goes before the shell mounts: the shell reads the joined
// flag as it mounts, and a user-bearing screen must never flash for someone on their way out. The
// gate paints its own state at once.
if (arrivedSignedOut()) {
  root.render(<SigningOutGate onDone={mountApp} />)
} else {
  mountApp()
}
