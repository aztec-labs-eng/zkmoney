import { BrowserRouter, Route, Routes } from "react-router-dom"
import { useEffect } from "react"
import Plausible from "plausible-tracker"
import { ObsidionAppProvider, ObsidionCoreProvider, useStorageContext } from "@obsidion/front-core"
import "./index.css"
import { ObsidionModalProvider } from "./contexts"
import { useAuthenticator, useCommunicator } from "./hooks"
import { Legal, PrivacyPolicy, TermsOfService, NotFound } from "./components"
import { Main, WalletPopup } from "./pages"
import {
  ENV,
  getEmailRegistryURL,
  GOOGLE_CLIENT_ID,
  useHardcodedArtifact,
  useLocalArtifactForToken,
} from "./utils"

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
      <ObsidionCoreProvider
        env={ENV}
        useHardcodedArtifact={useHardcodedArtifact}
        useLocalArtifactForToken={useLocalArtifactForToken}
      >
        <AppInner />
      </ObsidionCoreProvider>
    </>
  )
}

export default App

// exists to use useAuthenticator hook under ObsidionCoreProvider
const AppInner = () => {
  const { storageInitialized } = useStorageContext()

  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/sign" element={<WalletPopup />} />
        <Route path="/legal" element={<Legal />} />
        <Route path="/privacy" element={<PrivacyPolicy />} />
        <Route path="/terms-of-service" element={<TermsOfService />} />
        {storageInitialized && (
          <Route
            path="*"
            element={
              <ObsidionAppProvider
                registryUrl={getEmailRegistryURL()}
                googleClientId={GOOGLE_CLIENT_ID}
                useAuthenticator={useAuthenticator}
                useCommunicator={useCommunicator}
              >
                <ObsidionModalProvider>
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
                </ObsidionModalProvider>
              </ObsidionAppProvider>
            }
          />
        )}
      </Routes>
    </BrowserRouter>
  )
}
