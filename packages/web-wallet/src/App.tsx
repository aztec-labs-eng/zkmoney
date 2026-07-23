import {
  ObsidionAppProvider,
  ObsidionCoreProvider,
  useContractServiceContext,
} from "@obsidion/front-core"
import { Toast } from "@obsidion/web-ds"
import { BrowserRouter, Navigate, Outlet, Route, Routes } from "react-router-dom"
import { loadConfig } from "./config/env"
import { loadOnboardedIdentity } from "./features/identity/walletIdentity"
import { EnterAppScreen } from "./features/onboarding/EnterAppScreen"
import { OnboardingScreen } from "./features/onboarding/OnboardingScreen"
import { LinkViewScreen } from "./features/paylink/LinkViewScreen"
import { NewLinkScreen } from "./features/paylink/NewLinkScreen"
import { ReceiveScreen } from "./features/deposit/ReceiveScreen"
import { useAuthenticator } from "./platform/auth/useAuthenticator"
import { BrowserContractServiceStorage } from "./platform/contracts/BrowserContractServiceStorage"
import { WebStorageAdapter } from "./platform/storage/WebStorageAdapter"
import { AppShell, TabLayout } from "./ui/AppShell"
import { BootSplash, PxeBootProvider, usePxeBoot } from "./ui/PxeBoot"
import { ActivityScreen } from "./ui/screens/ActivityScreen"
import { HomeScreen } from "./ui/screens/HomeScreen"

const config = loadConfig()
const storageAdapter = new WebStorageAdapter()
const contractServiceStorage = new BrowserContractServiceStorage(config.network)

/**
 * Gate for wallet routes: visitors without a passkey-backed claimed identity
 * (loadOnboardedIdentity) go to /claim before any PXE wait; the rest see the
 * splash until the PXE is up AND the contract service exists, THEN
 * ObsidionAppProvider mounts — it renders null until the contract service is
 * set, so mounting it earlier would blank the screen.
 */
function WalletRoutes() {
  const { bootStatus, bootError } = usePxeBoot()
  const { contractService } = useContractServiceContext()

  if (!loadOnboardedIdentity()) return <Navigate to="/claim" replace />
  if (bootStatus === "error")
    return (
      <div style={{ padding: "24px 0" }}>
        <Toast kind="error" message={`PXE failed to start: ${bootError ?? "unknown error"}`} />
      </div>
    )
  if (bootStatus === "booting" || !contractService) return <BootSplash />
  return (
    <ObsidionAppProvider registryUrl={config.registryUrl} useAuthenticator={useAuthenticator}>
      <Outlet />
    </ObsidionAppProvider>
  )
}

export function App() {
  return (
    <ObsidionCoreProvider
      networkConfig={{ activeNetwork: config.network, nodeUrl: config.nodeUrl }}
      storageAdapter={storageAdapter}
      contractServiceStorage={contractServiceStorage}
      contractServiceOptions={{
        useHardcodedArtifact: true,
        useLocalArtifactForToken: true,
        addressRegistryURL: config.registryUrl,
      }}
    >
      <PxeBootProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<AppShell />}>
              {/* PXE-gated wallet surface */}
              <Route element={<WalletRoutes />}>
                <Route element={<TabLayout />}>
                  <Route index element={<HomeScreen />} />
                  <Route path="activity" element={<ActivityScreen />} />
                </Route>
                <Route path="links/new" element={<NewLinkScreen />} />
                <Route path="receive" element={<ReceiveScreen />} />
              </Route>
              {/* Onboarding + link view render without waiting for the PXE
                  (the link's payload rides the URL fragment) */}
              <Route path="claim/:handle?" element={<OnboardingScreen />} />
              <Route path="enter" element={<EnterAppScreen />} />
              <Route path="link" element={<LinkViewScreen />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </PxeBootProvider>
    </ObsidionCoreProvider>
  )
}
