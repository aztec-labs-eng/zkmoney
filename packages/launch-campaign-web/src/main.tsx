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
import { captureRemindersIntent } from "./reminders"
import { stripWalletSignInReturn, walletSignInReturn } from "./registration/walletSignIn"
import { SigningOutGate } from "./screens/SigningOut"
import { WalletSignInGate } from "./screens/WalletSignIn"
import { arrivedSignedOut } from "./signedOut"
import { wagmiAdapter } from "./wallet/config"

// Source first: it reads ?invite before captureInviteParam strips it.
captureTrafficSource()
captureInviteParam()
captureRemindersIntent()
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

// A wallet hand-back settles before the shell mounts: the shell reads the joined flag as it
// mounts, and a user-bearing screen must never flash for someone on their way out, nor the landing
// page for someone on their way back in. Each gate paints its own state at once.
const signInReturn = walletSignInReturn()
if (arrivedSignedOut()) {
  root.render(<SigningOutGate onDone={mountApp} />)
} else if (signInReturn) {
  stripWalletSignInReturn()
  root.render(<WalletSignInGate proof={signInReturn} onDone={mountApp} />)
} else {
  mountApp()
}
