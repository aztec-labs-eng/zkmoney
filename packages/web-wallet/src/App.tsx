import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { Network } from "@obsidion/sdk"
import { useEffect, useState } from "react"
import {
  AccountProvider,
  AssetProvider,
  ConfigProvider,
  LocalConfigStore,
  ContactStorage,
  IssuedConnectStorage,
  NameClaimStore,
  RequestStorage,
  ObsidionCoreProvider,
  PendingConnectBackStorage,
  PredicateScreeningService,
  ScreeningProvider,
  createOxideTeeSignerSource,
  passThroughScreener,
  useContractServiceContext,
} from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom"
import { getConfig } from "./config/env"
import { isDemoMode } from "./dev/demoFlag"
import { ErrorModalHost } from "./errors/ErrorModalHost"
import { bindAnalyticsConsent } from "./lib/analytics"
import { wireTxTimingAnalytics } from "./lib/txTimingAnalytics"
import { hasWalletEntry } from "./features/identity/admission"
import { loadOnboardedIdentity } from "./features/identity/walletIdentity"
import { runBootDetection, startDetectionLoop } from "./features/onboarding/webRegistration"
import { UnlockGate } from "./features/identity/UnlockGate"
import { EnterAppScreen } from "./features/onboarding/EnterAppScreen"
import { OnboardingScreen } from "./features/onboarding/OnboardingScreen"
import { GOOGLE_CALLBACK_PATH, GoogleCallbackScreen } from "./features/paylink/googleAuth"
import { LinkViewScreen } from "./features/paylink/LinkViewScreen"
import { NewLinkScreen } from "./features/paylink/NewLinkScreen"
import { NewSplitLinkScreen } from "./features/paylink/NewSplitLinkScreen"
import { SplitPotScreen } from "./features/paylink/SplitLinkScreen"
import { GroupScreen } from "./features/group/GroupScreen"
import { GroupSyncMount } from "./features/group/GroupSyncMount"
import { NewGroupScreen } from "./features/group/NewGroupScreen"
import { PendingPotScreen } from "./features/paylink/PendingPotScreen"
import { PotJoinScreen } from "./features/paylink/PotJoinScreen"
import { NewRequestLinkScreen } from "./features/requests/NewRequestLinkScreen"
import { RequestLandingScreen } from "./features/requests/RequestLandingScreen"
import { DepositScreen } from "./features/deposit/DepositScreen"
import { ReceiveScreen } from "./features/receive/ReceiveScreen"
import { ContactsScreen } from "./features/contacts/ContactsScreen"
import { SendScreen } from "./features/contacts/SendScreen"
import { ContactDetailScreen } from "./features/contacts/ContactDetailScreen"
import { ContactPayScreen } from "./features/contacts/ContactPayScreen"
import { ConnectReceiveScreen } from "./features/contacts/ConnectReceiveScreen"
import { hasConnectStash, stashInboundConnect } from "./features/contacts/connectReceive"
import { WithdrawScreen } from "./features/withdraw/WithdrawScreen"
import { useAuthenticator } from "./platform/auth/useAuthenticator"
import { XmtpMount } from "./platform/xmtp/XmtpMount"
import { NotificationsMount } from "./features/notifications/NotificationsMount"
import { PaylinkClaimMount } from "./features/notifications/PaylinkClaimMount"
import { useSipaDeposits } from "./features/deposit/useSipaDeposits"
import { BrowserContractServiceStorage } from "./platform/contracts/BrowserContractServiceStorage"
import { contactsWriteLock, requestsWriteLock } from "./platform/storage/contactsLock"
import { webStorage } from "./platform/storage/WebStorageAdapter"
import { AppShell, OnboardingLayout, SidebarLayout } from "./ui/AppShell"
import { LEGACY_POT_PATHS, LegacyRedirect } from "./ui/legacyRoutes"
import { BootSplash, PxeBootProvider, usePxeBoot } from "./ui/PxeBoot"
import { WagmiProvider } from "wagmi"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { RainbowKitProvider } from "@rainbow-me/rainbowkit"
import "@rainbow-me/rainbowkit/styles.css"
import "./features/deposit/rainbowkit.css"
import { rainbowkitTheme, wagmiConfig } from "./features/deposit/wagmi"

const queryClient = new QueryClient()
import { ActivityScreen } from "./ui/screens/ActivityScreen"
import { PotsScreen } from "./ui/screens/PotsScreen"
import { HomeScreen } from "./ui/screens/HomeScreen"
import { NotFoundScreen } from "./ui/screens/NotFoundScreen"
import { SettingsScreen } from "./ui/screens/SettingsScreen"

/**
 * Everything the provider tree needs, created on the App's first render (not
 * at module import) so a config error renders through the error boundary in
 * `main.tsx` instead of white-screening. References stay stable for the app's
 * lifetime — `useAsset` reconnects if the TEE signer source identity changes.
 */
function createAppServices() {
  const config = getConfig()
  const storageAdapter = webStorage
  // Construct the ContactStorage singleton first so it carries the cross-tab write lock and the
  // storage-event invalidation seam; ObsidionCoreProvider's later get() reuses this instance.
  ContactStorage.get(storageAdapter, contactsWriteLock)
  // Per-device ledger of minted handshake codes (Share @tag); screens reuse via get(). Shares the
  // contacts-write lock (distinct storage keys, one mutex) so two tabs' writes serialize.
  IssuedConnectStorage.get(storageAdapter, undefined, contactsWriteLock)
  // Outbox of connect-backs awaiting the U9 XMTP flusher; the /connect confirm enqueues here.
  PendingConnectBackStorage.get(storageAdapter, undefined, contactsWriteLock)
  // Cache of the L1 NameClaim artifacts that gate ClaimFPC eligibility; recoverable from the
  // Registry's log, so it is seeded here purely so later get() calls need no adapter.
  NameClaimStore.get(storageAdapter)
  // P2P payment requests — the receiver writes and the request UI observe the same instance.
  RequestStorage.get(storageAdapter, requestsWriteLock)
  return {
    config,
    storageAdapter,
    configService: new LocalConfigStore(storageAdapter),
    contractServiceStorage: new BrowserContractServiceStorage(config.network),
    // L1 address screening (withdraw recipient, deposit EOA). Unconfigured builds pass everything.
    screener: config.predicate
      ? new PredicateScreeningService(config.predicate)
      : passThroughScreener,
    // TEE co-signer for asserted-token operations. Portal comes from the oxide
    // tuple; an empty `config.enclaveUrl` dials the manifest's own enclaveUrl.
    assetOptions: {
      // Same seed as mobile: without it TokenStorage stays empty on web and
      // every loadAssets short-circuits to an empty asset list — no balance.
      initialTokensToLoad: [WALLET_TOKEN_SYMBOL],
      teeSignerSource: createOxideTeeSignerSource({
        l1RpcUrl: config.l1RpcUrl,
        l1Chain: config.l1Chain,
        transformEnclaveUrl: (url) => (config.enclaveUrl ? `${config.enclaveUrl}/rpc` : url),
      }),
    },
  }
}

/**
 * Non-deferrable lost-race/completion detection on app load — credential-free (a read-only
 * account-service client + public RPC), so it runs before and independent of unlock. A pending
 * identity is retracted if the name was lost and settled once the Registry confirms; the tag
 * presentation gate stays in claiming-in-progress until this first tick settles. The detection
 * loop then keeps polling while a record is open, so an in-session claim settles without a reload.
 */
function RegistrationDetectionMount() {
  useEffect(() => {
    void runBootDetection(getConfig()).catch(() => {})
    return startDetectionLoop(getConfig())
  }, [])
  return null
}

/**
 * PXE boot gate + AccountProvider for every surface. Waits for the PXE and the
 * contract service, then mounts AccountProvider so onboarding, paylink and
 * wallet screens all drive the SAME front-core hooks as mobile (useAccount,
 * usePaylink, PaylinkService).
 */
function AccountGate() {
  const { bootStatus, retryBoot } = usePxeBoot()
  const { contractService } = useContractServiceContext()

  if (bootStatus === "error")
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 16,
          padding: "24px 16px",
          maxWidth: 430,
          margin: "0 auto",
        }}
      >
        <PrimaryGradientButton title="Retry" onClick={retryBoot} />
      </div>
    )
  // Demo mode never boots a PXE, so no contract service is ever created.
  if (bootStatus === "booting" || (!contractService && !isDemoMode()))
    return (
      <div style={{ minHeight: "100dvh", display: "flex", flexDirection: "column" }}>
        <BootSplash />
      </div>
    )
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
  screener,
}: {
  assetOptions: ReturnType<typeof createAppServices>["assetOptions"]
  screener: ReturnType<typeof createAppServices>["screener"]
}) {
  return (
    <AssetProvider assetOptions={assetOptions}>
      {/* L1 address screening for the surfaces below it (withdraw recipient, deposit EOA). */}
      <ScreeningProvider screener={screener}>
        <Outlet />
      </ScreeningProvider>
    </AssetProvider>
  )
}

function SipaDepositsMount() {
  useSipaDeposits()
  return null
}

/**
 * Wallet routes require an entered identity (a name is NOT required — nameless
 * accounts are prompted to register from Home), waitlist admission (granted, or
 * a confirmed registration — the paid queue-skip), and an unlocked MSK: after a
 * refresh the key is memory-lost, so UnlockGate holds the surface behind a
 * passkey re-assert. Visitors failing the first two go to /claim, whose steps
 * (invite, pending-deposit) are the right surface for both.
 */
function WalletGate() {
  const location = useLocation()
  if (!loadOnboardedIdentity() || !hasWalletEntry()) return <Navigate to="/claim" replace />
  // A stashed inbound connect replays once the gates pass — e.g. after onboarding routed
  // away from /connect. The stash is consume-once, so this fires at most one redirect.
  if (location.pathname !== "/connect" && hasConnectStash()) {
    return <Navigate to="/connect" replace />
  }
  return (
    <UnlockGate>
      {/* Unlocked only: the lock/visibility-scoped XMTP client + stage-2 inbox. Demo mode has no
          network identity to register, so it renders the seeded stores as-is. */}
      {!isDemoMode() && <XmtpMount />}
      <NotificationsMount />
      {!isDemoMode() && <PaylinkClaimMount />}
      {/* Group rosters ride the invite rail; this keeps the local group index in step with it. */}
      {!isDemoMode() && <GroupSyncMount />}
      {/* The SIPA sync loop runs on every wallet route, so an open deposit sheet advances anywhere. */}
      <SipaDepositsMount />
      <Outlet />
    </UnlockGate>
  )
}

export function App() {
  const [services] = useState(createAppServices)
  // Stash an inbound /connect packet before any gate redirect can drop the fragment.
  useState(stashInboundConnect)
  // Config hydrates before the rest of the tree (and so before PXE boot):
  // the future remote layer feeds endpoints into that very boot path.
  const [configReady, setConfigReady] = useState(false)
  useEffect(() => {
    void services.configService.init().then(() => {
      // Bound before first render so even pre-route events (PXE boot) are consent-gated.
      bindAnalyticsConsent(() => services.configService.get("analyticsConsent"))
      wireTxTimingAnalytics()
      setConfigReady(true)
    })
  }, [services])
  if (!configReady) return null
  return (
    // No reconnect on load: a session reads no wallet until the user connects.
    <WagmiProvider config={wagmiConfig()} reconnectOnMount={false}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider theme={rainbowkitTheme} modalSize="compact">
          <ConfigProvider service={services.configService}>
            <ObsidionCoreProvider
              networkConfig={{
                activeNetwork: services.config.network,
                nodeUrl: services.config.nodeUrl,
                nodeApiKey: services.config.nodeApiKey,
                l1RpcUrl: services.config.l1RpcUrl,
                // NetworkStorage only builds the mainnet row when this is set; without it a
                // mainnet build has no current network and getNetwork() throws at boot.
                enableMainnet: services.config.network === Network.MAINNET,
              }}
              storageAdapter={services.storageAdapter}
              contractServiceStorage={services.contractServiceStorage}
              contractServiceOptions={{
                useHardcodedArtifact: true,
                addressRegistryURL: services.config.addressRegistryUrl,
                oxideEnvProfile: services.config.oxideProfile,
              }}
            >
              <RegistrationDetectionMount />
              <PxeBootProvider>
                <BrowserRouter>
                  <Routes>
                    {/* Google's OAuth redirect (email-locked paylink claims) — outside AppShell AND the
                PXE gate on purpose: it renders in a popup that only relays the token to its
                opener, so booting a PXE there would be a multi-second stall for a window about to
                close. */}
                    <Route path={GOOGLE_CALLBACK_PATH} element={<GoogleCallbackScreen />} />
                    <Route element={<AppShell />}>
                      {/* `/links…` URLs forward to the Groups & Links surface with their fragment
                          intact. Outside every gate: forwarding a URL needs no PXE. */}
                      {Object.entries(LEGACY_POT_PATHS).map(([from, to]) => (
                        <Route key={from} path={from} element={<LegacyRedirect to={to} />} />
                      ))}
                      <Route path="links/*" element={<LegacyRedirect to="/pots" />} />
                      {/* Payment-request link entry. The page itself sits outside AccountGate so
                    the SIPA pay-QR paints before PXE is up; the accountless right pane
                    nests AccountGate + the existing /claim wizard (OnboardingScreen). */}
                      <Route path="request" element={<RequestLandingScreen />}>
                        <Route element={<AccountGate />}>
                          <Route index element={<OnboardingScreen embedded />} />
                        </Route>
                      </Route>
                      {/* PXE-gated; AccountProvider (useAccount) for every surface. */}
                      <Route element={<AccountGate />}>
                        {/* Onboarding needs only useAccount — kept out of the asset layer. The signup
                      wizard is full-bleed (it carries its own invitation chrome). */}
                        <Route path="claim/:handle?" element={<OnboardingScreen />} />
                        <Route path="enter" element={<EnterAppScreen />} />
                        {/* Wallet + paylink surfaces additionally mount the asset layer. */}
                        <Route
                          element={
                            <AssetGate
                              assetOptions={services.assetOptions}
                              screener={services.screener}
                            />
                          }
                        >
                          {/* Wallet surface: desktop sidebar shell; requires a claimed identity +
                        unlocked MSK (WalletGate renders the unlock pane inside the shell). */}
                          <Route element={<SidebarLayout />}>
                            <Route element={<WalletGate />}>
                              <Route index element={<HomeScreen />} />
                              <Route path="activity" element={<ActivityScreen />} />
                              <Route path="settings" element={<SettingsScreen />} />
                              <Route path="pots" element={<PotsScreen />} />
                              <Route path="pots/new-link" element={<NewLinkScreen />} />
                              <Route path="pots/new-pot" element={<NewSplitLinkScreen />} />
                              <Route path="pots/new-group" element={<NewGroupScreen />} />
                              {/* In-app pot view; the shared /link#… URL serves the same
                                  component in the onboarding card. */}
                              <Route path="pots/pot" element={<SplitPotScreen />} />
                              {/* A group is a shared ledger, not a link: the fragment is its id
                                  (or the roster announcement that materialises it). */}
                              <Route path="groups" element={<GroupScreen />} />
                              {/* A pot that has been invited but not yet created. */}
                              <Route path="pots/invite" element={<PendingPotScreen />} />
                              <Route path="join" element={<PotJoinScreen />} />
                              <Route path="requests/new" element={<NewRequestLinkScreen />} />
                              <Route path="deposit" element={<DepositScreen />} />
                              <Route path="receive" element={<ReceiveScreen />} />
                              <Route path="send" element={<SendScreen />} />
                              <Route path="contacts" element={<ContactsScreen />} />
                              <Route path="connect" element={<ConnectReceiveScreen />} />
                              <Route path="contacts/:idOrTag" element={<ContactDetailScreen />} />
                              <Route
                                path="contacts/:idOrTag/send"
                                element={<ContactPayScreen mode="send" />}
                              />
                              <Route path="withdraw" element={<WithdrawScreen />} />
                            </Route>
                          </Route>
                          {/* Link view is identity-free but needs the asset layer to claim. */}
                          <Route element={<OnboardingLayout />}>
                            <Route path="link" element={<LinkViewScreen />} />
                          </Route>
                        </Route>
                      </Route>
                      {/* Unknown routes: branded 404 outside the PXE gate — no boot splash for a dead URL. */}
                      <Route element={<OnboardingLayout />}>
                        <Route path="*" element={<NotFoundScreen />} />
                      </Route>
                    </Route>
                  </Routes>
                </BrowserRouter>
                {/* Global error/info modal — any catch block surfaces it via showErrorModal(). */}
                <ErrorModalHost />
              </PxeBootProvider>
            </ObsidionCoreProvider>
          </ConfigProvider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  )
}
