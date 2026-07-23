import {
  ObsidionAppProvider,
  ObsidionCoreProvider,
  createOxideTeeSignerSource,
  useContractServiceContext,
} from "@obsidion/front-core"
import { Network } from "@obsidion/sdk"
import { Toast } from "@obsidion/web-ds"
import { foundry, mainnet, sepolia } from "viem/chains"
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

const l1Chain =
  config.network === Network.MAINNET
    ? mainnet
    : config.network === Network.TESTNET
      ? sepolia
      : foundry

// Sandbox has no baked oxide profile — point ContractService at the registry's
// local manifest so `getOxideClient()` (address overlay + TEE portal) resolves.
// Other networks fall through to the baked `OXIDE_ENV_PROFILES` default.
const oxideEnvProfile =
  config.network === Network.SANDBOX
    ? { manifestUrl: `${config.registryUrl}/oxide/sandbox.json`, version: config.oxideVersion }
    : undefined

// TEE co-signer for asserted-token operations. Portal comes from the oxide
// tuple; the enclave is reached same-origin through the vite `/svc/enclave`
// proxy (browsers can't hit the raw sandbox enclave cross-origin). Stable
// module-level ref — `useAsset` reconnects if this identity changes.
const teeSignerSource = createOxideTeeSignerSource({
  l1RpcUrl: config.l1RpcUrl,
  l1Chain,
  transformEnclaveUrl: () => `${config.enclaveUrl}/rpc`,
})
const assetOptions = { teeSignerSource }

/**
 * PXE + provider gate for EVERY app surface. Shows the boot splash until the
 * PXE is up AND the contract service exists, then mounts ObsidionAppProvider
 * (Account / Asset / PaylinkRegistry) — so onboarding, paylink and wallet
 * screens all drive the SAME front-core hooks (useAccount, usePaylink,
 * PaylinkService) as mobile instead of a web-only gateway.
 */
function AppProviders() {
  const { bootStatus, bootError } = usePxeBoot()
  const { contractService } = useContractServiceContext()

  if (bootStatus === "error")
    return (
      <div style={{ padding: "24px 0" }}>
        <Toast kind="error" message={`PXE failed to start: ${bootError ?? "unknown error"}`} />
      </div>
    )
  if (bootStatus === "booting" || !contractService) return <BootSplash />
  return (
    <ObsidionAppProvider
      registryUrl={config.registryUrl}
      useAuthenticator={useAuthenticator}
      assetOptions={assetOptions}
    >
      <Outlet />
    </ObsidionAppProvider>
  )
}

/** Wallet routes additionally require a claimed identity — visitors without one go to /claim. */
function WalletGate() {
  if (!loadOnboardedIdentity()) return <Navigate to="/claim" replace />
  return <Outlet />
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
        oxideEnvProfile,
      }}
    >
      <PxeBootProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<AppShell />}>
              {/* All surfaces mount under the app providers (PXE-gated). */}
              <Route element={<AppProviders />}>
                {/* Wallet surface additionally requires a claimed identity. */}
                <Route element={<WalletGate />}>
                  <Route element={<TabLayout />}>
                    <Route index element={<HomeScreen />} />
                    <Route path="activity" element={<ActivityScreen />} />
                  </Route>
                  <Route path="links/new" element={<NewLinkScreen />} />
                  <Route path="receive" element={<ReceiveScreen />} />
                </Route>
                {/* Onboarding + link view are identity-free but still use the hooks. */}
                <Route path="claim/:handle?" element={<OnboardingScreen />} />
                <Route path="enter" element={<EnterAppScreen />} />
                <Route path="link" element={<LinkViewScreen />} />
              </Route>
            </Route>
          </Routes>
        </BrowserRouter>
      </PxeBootProvider>
    </ObsidionCoreProvider>
  )
}
