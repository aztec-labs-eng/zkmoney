import { BrowserRouter, Route, Routes } from "react-router-dom"
import { useEffect } from "react"
import "./index.css"
import {
  AccountProvider,
  AssetProvider,
  NetworkProvider,
  UIConfigProvider,
  AccountModalProvider,
  // ServiceMonitoringProvider,
  ObsidionDeployerProvider,
} from "src/contexts"
import { PaymentLinkProvider } from "src/contexts/PaymentLinkContext"
import { UserPreferencesProvider } from "src/contexts/useUserPreferencesContext"
import { GoogleOAuthProvider } from "@react-oauth/google"
import { NotFound } from "./components/NotFound"
import { Main, WalletPopup } from "./pages"
import Plausible from "plausible-tracker"

const App = () => {
  useEffect(() => {
    const plausible = Plausible({
      domain: "app.obsidion.xyz",
      trackLocalhost: false,
    })
    // Track the current page view
    plausible.trackPageview()
    // Track page views on route changes
    const handleRouteChange = () => plausible.trackPageview()
    window.addEventListener("popstate", handleRouteChange)
    return () => {
      window.removeEventListener("popstate", handleRouteChange)
    }
  }, [])

  return (
    <>
      <UIConfigProvider>
        <NetworkProvider>
          <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Routes>
              <Route path="/sign" element={<WalletPopup />} />
              <Route
                path="*"
                element={
                  <GoogleOAuthProvider clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID}>
                    <ObsidionDeployerProvider>
                      <AccountProvider>
                        <AssetProvider>
                          <AccountModalProvider>
                            <UserPreferencesProvider>
                              <PaymentLinkProvider>
                                <Routes>
                                  <Route path="/" element={<Main />}>
                                    <Route index element={null} />
                                    <Route path="transactions" element={null} />
                                    <Route path="apps" element={null} />
                                    <Route path="addressbook" element={null} />
                                    <Route path="email_payments" element={null} />
                                    <Route path="identity" element={null} />
                                    <Route path="note_discovery" element={null} />
                                    <Route path="getinfo" element={null} />
                                    <Route path="settings" element={null} />
                                  </Route>
                                  <Route path="*" element={<NotFound />} />
                                </Routes>
                              </PaymentLinkProvider>
                            </UserPreferencesProvider>
                          </AccountModalProvider>
                        </AssetProvider>
                      </AccountProvider>
                    </ObsidionDeployerProvider>
                  </GoogleOAuthProvider>
                }
              />
            </Routes>
          </BrowserRouter>
        </NetworkProvider>
      </UIConfigProvider>
    </>
  )
}

export default App
