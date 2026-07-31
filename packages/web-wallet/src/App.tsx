import { useState } from "react"
import {
  AccountProvider,
  AssetProvider,
  ContactStorage,
  IssuedConnectStorage,
  ObsidionCoreProvider,
  PendingConnectBackStorage,
  PendingConnectBackStorage,
  createOxideTeeSignerSource,
  useContractServiceContext,
} from "@obsidion/front-core"
import { PrimaryGradientButton, Toast } from "@obsidion/web-ds"
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom"
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom"
import { getConfig } from "./config/env"
import { loadOnboardedIdentity } from "./features/identity/walletIdentity"
import { UnlockGate } from "./features/identity/UnlockGate"
import { EnterAppScreen } from "./features/onboarding/EnterAppScreen"
import { OnboardingScreen } from "./features/onboarding/OnboardingScreen"
import { X_CALLBACK_PATH } from "./features/onboarding/oxideOnboarding"
import { XCallbackScreen } from "./features/onboarding/XCallbackScreen"
import { LinkViewScreen } from "./features/paylink/LinkViewScreen"
import { NewLinkScreen } from "./features/paylink/NewLinkScreen"
import { ReceiveScreen } from "./features/deposit/ReceiveScreen"
import { ContactsScreen } from "./features/contacts/ContactsScreen"
import { ContactDetailScreen } from "./features/contacts/ContactDetailScreen"
import { ConnectReceiveScreen } from "./features/contacts/ConnectReceiveScreen"
import { ConnectReceiveScreen } from "./features/contacts/ConnectReceiveScreen"
import { MyCodeScreen } from "./features/contacts/MyCodeScreen"
import { hasConnectStash, stashInboundConnect } from "./features/contacts/connectReceive"
import { hasConnectStash, stashInboundConnect } from "./features/contacts/connectReceive"
import { WithdrawScreen } from "./features/withdraw/WithdrawScreen"
import { useAuthenticator } from "./platform/auth/useAuthenticator"
import { XmtpMount } from "./platform/xmtp/XmtpMount"
import { XmtpMount } from "./platform/xmtp/XmtpMount"
import { BrowserContractServiceStorage } from "./platform/contracts/BrowserContractServiceStorage"
import { contactsWriteLock } from "./platform/storage/contactsLock"
import { WebStorageAdapter } from "./platform/storage/WebStorageAdapter"
import { AppShell, TabLayout } from "./ui/AppShell"
import { BootSplash, PxeBootProvider, usePxeBoot } from "./ui/PxeBoot"
import { ActivityScreen } from "./ui/screens/ActivityScreen"
import { HomeScreen } from "./ui/screens/HomeScreen"

/**
 * Everything the provider tree needs, created on the App's first render (not
 * at module import) so a config error renders through the error boundary in
 * `main.tsx` instead of white-screening. References stay stable for the app's
 * lifetime — `useAsset` reconnects if the TEE signer source identity changes.
 */
function createAppServices() {
  const config = getConfig()
  const storageAdapter = new WebStorageAdapter()
  // Construct the ContactStorage singleton first so it carries the cross-tab write lock and the
  // storage-event invalidation seam; ObsidionCoreProvider's later get() reuses this instance.
  ContactStorage.get(storageAdapter, contactsWriteLock)
  // Per-device ledger of minted handshake codes (my-code); screens reuse via get(). Shares the
  // contacts-write lock (distinct storage keys, one mutex) so two tabs' writes serialize.
  IssuedConnectStorage.get(storageAdapter, undefined, contactsWriteLock)
  // Outbox of connect-backs awaiting the U9 XMTP flusher; the /connect confirm enqueues here.
  PendingConnectBackStorage.get(storageAdapter, undefined, contactsWriteLock)
  // Per-device ledger of minted handshake codes (my-code); screens reuse via get(). Shares the
  // contacts-write lock (distinct storage keys, one mutex) so two tabs' writes serialize.
  IssuedConnectStorage.get(storageAdapter, undefined, contactsWriteLock)
  // Outbox of connect-backs awaiting the U9 XMTP flusher; the /connect confirm enqueues here.
  PendingConnectBackStorage.get(storageAdapter, undefined, contactsWriteLock)
  return {
    config,
    storageAdapter,
    contractServiceStorage: new BrowserContractServiceStorage(config.network),
    // TEE co-signer for asserted-token operations. Portal comes from the oxide
    // tuple; the enclave defaults to the same-origin vite `/svc/enclave` proxy,
    // and `VITE_ENCLAVE_URL=""` dials the manifest's URL directly.
    assetOptions: {
      // Same seed as mobile: without it TokenStorage stays empty on web and
      // every loadAssets short-circuits to an empty asset list — no balance.
      initialTokensToLoad: ["BOLD"],
      teeSignerSource: createOxideTeeSignerSource({
        l1RpcUrl: config.l1RpcUrl,
        l1Chain: config.l1Chain,
        transformEnclaveUrl: (url) => (config.enclaveUrl ? `${config.enclaveUrl}/rpc` : url),
      }),
    },
  }
}

/**
 * PXE boot gate + AccountProvider for every surface. Waits for the PXE and the
 * contract service, then mounts AccountProvider so onboarding, paylink and
 * wallet screens all drive the SAME front-core hooks as mobile (useAccount,
 * usePaylink, PaylinkService). The asset layer is deliberately NOT here — see
 * AssetGate.
 */
function AccountGate() {
  const { bootStatus, bootError, retryBoot } = usePxeBoot()
  const { contractService } = useContractServiceContext()

  if (bootStatus === "error")
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 16, padding: "24px 0" }}>
        <Toast kind="error" message={`PXE failed to start: ${bootError ?? "unknown error"}`} />
        <PrimaryGradientButton title="Retry" onClick={retryBoot} />
      </div>
    )
  if (bootStatus === "booting" || !contractService) return <BootSplash />
  return (
    <AccountProvider useAuthenticator={useAuthenticator}>
      <Outlet />
    </AccountProvider>
  )
}

/**
 * The asset layer (token service, balances, TEE-signer connect) — mounted only
 * around the wallet + paylink surfaces that consume it. Onboarding stays out of
 * it on purpose: running `useAsset`'s PXE work (token registration, balance
 * sync, TEE connect) alongside the sponsored account-setup tx starves it on the
 * single-threaded browser PXE, which hangs onboarding on slower machines.
 */
function AssetGate({
  assetOptions,
}: {
  assetOptions: ReturnType<typeof createAppServices>["assetOptions"]
}) {
  return (
    <AssetProvider assetOptions={assetOptions}>
      <Outlet />
    </AssetProvider>
  )
}

/**
 * Wallet routes require a claimed identity — visitors without one go to
 * /claim — and an unlocked MSK: after a refresh the key is memory-lost, so
 * UnlockGate holds the surface behind a passkey re-assert.
 */
function WalletGate() {
  const location = useLocation()
  const location = useLocation()
  if (!loadOnboardedIdentity()) return <Navigate to="/claim" replace />
  // A stashed inbound connect (KTD-6) replays once the gates pass — e.g. after onboarding routed
  // away from /connect. The stash is consume-once, so this fires at most one redirect.
  if (location.pathname !== "/connect" && hasConnectStash()) {
    return <Navigate to="/connect" replace />
  }
  // A stashed inbound connect replays once the gates pass — e.g. after onboarding routed
  // away from /connect. The stash is consume-once, so this fires at most one redirect.
  if (location.pathname !== "/connect" && hasConnectStash()) {
    return <Navigate to="/connect" replace />
  }
  return (
    <UnlockGate>
      {/* Unlocked only: the lock/visibility-scoped XMTP client + stage-2 inbox. */}
      <XmtpMount />
      {/* Unlocked only: the lock/visibility-scoped XMTP client + stage-2 inbox. */}
      <XmtpMount />
      <Outlet />
    </UnlockGate>
  )
}

export function App() {
  const [services] = useState(createAppServices)
  // Stash an inbound /connect packet before any gate redirect can drop the fragment (KTD-6).
  useState(stashInboundConnect)
  // Stash an inbound /connect packet before any gate redirect can drop the fragment.
  useState(stashInboundConnect)
  return (
    <ObsidionCoreProvider
      networkConfig={{ activeNetwork: services.config.network, nodeUrl: services.config.nodeUrl }}
      storageAdapter={services.storageAdapter}
      contractServiceStorage={services.contractServiceStorage}
      contractServiceOptions={{
        useHardcodedArtifact: true,
        useLocalArtifactForToken: true,
        addressRegistryURL: services.config.addressRegistryUrl,
        oxideEnvProfile: services.config.oxideProfile,
      }}
    >
      <PxeBootProvider>
        <BrowserRouter>
          <Routes>
            {/* X's OAuth redirect. Outside AppShell AND the PXE gate on purpose: it renders in a
                popup that only relays the code to its opener, so booting a PXE there would be a
                multi-second stall for a window about to close. */}
            <Route path={X_CALLBACK_PATH} element={<XCallbackScreen />} />
            <Route element={<AppShell />}>
              {/* PXE-gated; AccountProvider (useAccount) for every surface. */}
              <Route element={<AccountGate />}>
                {/* Onboarding needs only useAccount — kept out of the asset layer. */}
                <Route path="claim/:handle?" element={<OnboardingScreen />} />
                <Route path="enter" element={<EnterAppScreen />} />
                {/* Wallet + paylink surfaces additionally mount the asset layer. */}
                <Route element={<AssetGate assetOptions={services.assetOptions} />}>
                  {/* Wallet surface additionally requires a claimed identity + unlocked MSK. */}
                  <Route element={<WalletGate />}>
                    <Route element={<TabLayout />}>
                      <Route index element={<HomeScreen />} />
                      <Route path="activity" element={<ActivityScreen />} />
                    </Route>
                    <Route path="links/new" element={<NewLinkScreen />} />
                    <Route path="receive" element={<ReceiveScreen />} />
                    <Route path="contacts" element={<ContactsScreen />} />
                    <Route path="contacts/my-code" element={<MyCodeScreen />} />
                    <Route path="connect" element={<ConnectReceiveScreen />} />
                    <Route path="connect" element={<ConnectReceiveScreen />} />
                    <Route path="contacts/:idOrTag" element={<ContactDetailScreen />} />
                    <Route path="withdraw" element={<WithdrawScreen />} />
                  </Route>
                  {/* Link view is identity-free but needs the asset layer to claim. */}
                  <Route path="link" element={<LinkViewScreen />} />
                </Route>
              </Route>
            </Route>
          </Routes>
        </BrowserRouter>
      </PxeBootProvider>
    </ObsidionCoreProvider>
  )
}
