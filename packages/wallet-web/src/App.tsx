import { BrowserRouter, Route, Routes } from "react-router-dom"
import { useEffect } from "react"
import "./index.css"
import {
  AccountProvider,
  AssetProvider,
  NetworkProvider,
  UIConfigProvider,
  AccountModalProvider,
  ContractServiceProvider,
  UserPreferencesProvider,
  EmailRegistrationProvider,
} from "src/contexts"
import { Legal, PrivacyPolicy, TermsOfService } from "./components"
import { PaymentLinkProvider } from "src/contexts/PaymentLinkContext"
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
          <ContractServiceProvider>
            <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
              <Routes>
                <Route path="/sign" element={<WalletPopup />} />
                <Route path="/legal" element={<Legal />} />
                <Route path="/privacy" element={<PrivacyPolicy />} />
                <Route path="/terms-of-service" element={<TermsOfService />} />
                <Route
                  path="*"
                  element={
                    <GoogleOAuthProvider clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID}>
                      <AccountProvider>
                        <AssetProvider>
                          <UserPreferencesProvider>
                            <EmailRegistrationProvider>
                              <AccountModalProvider>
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
                              </AccountModalProvider>
                            </EmailRegistrationProvider>
                          </UserPreferencesProvider>
                        </AssetProvider>
                      </AccountProvider>
                    </GoogleOAuthProvider>
                  }
                />
              </Routes>
            </BrowserRouter>
          </ContractServiceProvider>
        </NetworkProvider>
      </UIConfigProvider>
    </>
  )
}

export default App
