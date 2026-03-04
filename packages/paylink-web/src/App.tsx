import { lazy, Suspense } from "react"
import { BrowserRouter, Routes, Route } from "react-router-dom"
import { WagmiProvider } from "wagmi"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { RainbowKitProvider, darkTheme } from "@rainbow-me/rainbowkit"
import { GoogleOAuthProvider } from "@react-oauth/google"
import { config } from "src/config/wagmi"
import { GOOGLE_CLIENT_ID } from "src/config/relayer"
import ErrorBoundary from "src/components/ErrorBoundary"
import HomePage from "src/pages/HomePage"
import SendViaLinkPage from "src/pages/SendViaLinkPage"
import TwitterCallbackPage from "src/pages/TwitterCallbackPage"

// Lazy-load ClaimPage to avoid pulling heavy Aztec deps on every page
const ClaimPage = lazy(() =>
  import("src/pages/ClaimPage").catch((err) => {
    console.error("Failed to load ClaimPage:", err)
    return {
      default: () => (
        <div className="min-h-screen bg-[#0A0A0A] text-white p-6">
          Failed to load claim page: {err.message}
        </div>
      ),
    }
  }),
)

const queryClient = new QueryClient()
const hasGoogleOAuthConfig = GOOGLE_CLIENT_ID.trim().length > 0

export default function App() {
  const appRoutes = (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/send" element={<SendViaLinkPage />} />
        <Route path="/twitter-callback" element={<TwitterCallbackPage />} />
        <Route
          path="/claim"
          element={
            <Suspense fallback={<div className="min-h-screen bg-[#0A0A0A]" />}>
              <ClaimPage />
            </Suspense>
          }
        />
      </Routes>
    </BrowserRouter>
  )

  return (
    <ErrorBoundary>
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>
          <RainbowKitProvider theme={darkTheme({ accentColor: "#A000FF" })}>
            {hasGoogleOAuthConfig ? (
              <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>{appRoutes}</GoogleOAuthProvider>
            ) : (
              appRoutes
            )}
          </RainbowKitProvider>
        </QueryClientProvider>
      </WagmiProvider>
    </ErrorBoundary>
  )
}
