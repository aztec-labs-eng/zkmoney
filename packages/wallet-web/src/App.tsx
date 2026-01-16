import { BrowserRouter, Route, Routes } from "react-router-dom"
import { useEffect } from "react"
import Plausible from "plausible-tracker"
import {
  ObsidionAppProvider,
  ObsidionCoreProvider,
  useContractServiceContext,
  useAztecContext,
  useStorageContext,
  // ObsidionBridgeProvider,
} from "@obsidion/front-core"
import "./index.css"
import { ObsidionModalProvider } from "./contexts"
// import { useAuthenticator, useCommunicator, useWindowDimensions, useThemeSystem } from "./hooks"
import { useAuthenticator, useWindowDimensions, useThemeSystem } from "./hooks"
import {
  Legal,
  PrivacyPolicy,
  TermsOfService,
  NotFound,
  TestnetResetConfirmation,
  MaintenanceModal,
} from "./components"
// import { Main, WalletPopup } from "./pages"
import { Main } from "./pages"
import {
  ENV,
  getEmailRegistryURL,
  GOOGLE_CLIENT_ID,
  useHardcodedArtifact,
  useLocalArtifactForToken,
  useHardcodedAddresses,
  UNDER_MAINTENANCE,
} from "./utils"
import { BrowserContractServiceStorage, WebStorageAdapter } from "./backend"
import { GoogleOAuthProvider } from "@react-oauth/google"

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
      <MaintenanceModal isOpen={UNDER_MAINTENANCE} />
      {!UNDER_MAINTENANCE && (
        <ObsidionCoreProvider
          env={ENV}
          storageAdapter={new WebStorageAdapter()}
          contractServiceStorage={new BrowserContractServiceStorage("testnet")}
          contractServiceOptions={{
            useHardcodedArtifact: useHardcodedArtifact,
            useLocalArtifactForToken: useLocalArtifactForToken,
            useHardcodedAddresses: useHardcodedAddresses,
          }}
          useWindowDimensions={useWindowDimensions}
          useThemeSystem={useThemeSystem}
        >
          <AppInner />
        </ObsidionCoreProvider>
      )}
    </>
  )
}

export default App

// exists to use useAuthenticator hook under ObsidionCoreProvider
const AppInner = () => {
  const { storageAdapter } = useStorageContext()
  const contractService = useContractServiceContext()
  // const { currentNetwork, initializePXE, setPXE } = useAztecContext()
  const { currentNetwork, initializePXE } = useAztecContext()

  useEffect(() => {
    const initPXE = async () => {
      const isPopup = window.location.pathname.includes("sign")
      if (!isPopup && currentNetwork !== null) {
        await initializePXE()
        // const pxe = await initializePXE()
        // if (pxe) {
        //   setPXE(pxe)
        // }
      }
    }
    initPXE()
  }, [currentNetwork])

  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <TestnetResetConfirmation
        isOpen={contractService.resetConfirmation.isOpen}
        onConfirm={contractService.handleResetConfirm}
        onCancel={contractService.handleResetCancel}
        networkName={currentNetwork?.name || "testnet"}
        resetType={contractService.resetConfirmation.type}
      />
      <Routes>
        {/* <Route path="/sign" element={<WalletPopup />} /> */}
        <Route path="/legal" element={<Legal />} />
        <Route path="/privacy" element={<PrivacyPolicy />} />
        <Route path="/terms-of-service" element={<TermsOfService />} />
        {storageAdapter && (
          <Route
            path="*"
            element={
              <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
                {/* <ObsidionBridgeProvider isPopup={false}> */}
                <ObsidionAppProvider
                  registryUrl={getEmailRegistryURL()}
                  googleClientId={GOOGLE_CLIENT_ID}
                  useAuthenticator={useAuthenticator}
                  // useCommunicator={useCommunicator}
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
                {/* </ObsidionBridgeProvider> */}
              </GoogleOAuthProvider>
            }
          />
        )}
      </Routes>
    </BrowserRouter>
  )
}
