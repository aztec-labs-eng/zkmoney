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
import { arrivedFromWallet } from "./registration/handoff"
import { readWalletArrival, WalletArrival } from "./WalletArrival"
import { stripWalletSignIn } from "./walletSignIn"
import { wagmiAdapter } from "./wallet/config"

// Source first: it reads ?invite before captureInviteParam strips it.
captureTrafficSource()
captureInviteParam()
preloadImages()

if (discardIncompatibleCampaignSession()) {
  setJoined(false)
  clearCompletionState()
}

// A sign-in proof is single-use and leaves the URL before anything else runs; the signed-out
// marker stays until the sign-out lands (WalletArrival).
const arrival = readWalletArrival()
if (arrival?.kind === "sign-in") stripWalletSignIn()
const fromWallet = arrival !== null && arrivedFromWallet()

const queryClient = new QueryClient()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WagmiProvider config={wagmiAdapter.wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <WalletArrival arrival={arrival} fromWallet={fromWallet}>
          <App />
        </WalletArrival>
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
)
