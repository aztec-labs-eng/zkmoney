import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { WagmiProvider } from "wagmi"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "../../design-system/src/styles/styles.css"
import "./app.css"
import { App } from "./App"
import { prefetchEligibilityTree } from "./eligibility"
import { captureInviteParam } from "./invites"
import { preloadImages } from "./preloadImages"
import { wagmiAdapter } from "./wallet/config"

captureInviteParam()
preloadImages()
prefetchEligibilityTree()

const queryClient = new QueryClient()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WagmiProvider config={wagmiAdapter.wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
)
