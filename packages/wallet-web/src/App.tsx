import { BrowserRouter, Route, Routes } from "react-router-dom"
import { useEffect } from "react"
import "./index.css"
import { ObsidionAppProvider, ObsidionCoreProvider } from "src/contexts"
import { Legal, PrivacyPolicy, TermsOfService, NotFound } from "./components"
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
      <ObsidionCoreProvider>
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Routes>
            <Route path="/sign" element={<WalletPopup />} />
            <Route path="/legal" element={<Legal />} />
            <Route path="/privacy" element={<PrivacyPolicy />} />
            <Route path="/terms-of-service" element={<TermsOfService />} />
            <Route
              path="*"
              element={
                <ObsidionAppProvider>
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
                </ObsidionAppProvider>
              }
            />
          </Routes>
        </BrowserRouter>
      </ObsidionCoreProvider>
    </>
  )
}

export default App
