import { setPerfLogFlag } from "@obsidion/sdk"
import { DappConnectScreen } from "./dapp/DappConnectScreen"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { lazy, Suspense, useState, type ReactNode } from "react"
import { serviceStatus, type ReadonlyStore, type ServiceState } from "@obsidion/front-core"
import { ScreeningProvider, useStore } from "@obsidion/front-core/react"
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useMatch,
  useOutlet,
} from "react-router-dom"
import { ScanNavigationProvider } from "./ui/scan/ScanNavigation"
import type { PageBoot } from "./app/sessionDeps"
import { proveTxPerfLogsEnabled } from "./config/features"
import { useDemoMode } from "./dev/demoFlag"
import { Modal, ModalHost } from "./ui/parts/Modal"
import flowStyles from "./ui/parts/flow/flow.module.css"
import { OnboardingSpinnerBody } from "./ui/onboarding/OnboardingCard"
import signupCopy from "@obsidion/wallet-features/onboarding/OnboardingScreen/OnboardingScreen.copy"
import { ErrorModalHost } from "./errors/ErrorModalHost"
import { useAnalytics, type Analytics } from "./lib/analytics"
import { wireTxTimingAnalytics } from "./lib/txTimingAnalytics"
import { enteredIdentity } from "./session/account"
import { NameRequiredScreen } from "./ui/shell/NameRequiredScreen"
import { BalanceMovingScreen } from "./ui/backupPasskey/BalanceMovingScreen"
import { LinkWaitsScreen } from "./ui/backupPasskey/LinkWaitsScreen"
import { useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import type { WalletAction } from "@obsidion/wallet-features/actionGate"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { UnlockGate } from "./ui/identity/UnlockGate/UnlockGate"
import { EnterAppScreen } from "./ui/onboarding/EnterAppScreen/EnterAppScreen"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { OnboardingScreen } from "./ui/onboarding/OnboardingScreen/OnboardingScreen"
import { LinkViewScreen } from "./ui/paylink/LinkViewScreen/LinkViewScreen"
import { ClaimRoute } from "./ui/paylink/PaylinkOnboardingScreen"
import { NewLinkScreen, newLinkOpener } from "./ui/paylink/NewLinkScreen/NewLinkScreen"
import { RequestLandingScreen } from "./ui/requests/RequestLandingScreen/RequestLandingScreen"
import { SplitLandingScreen } from "./ui/splits/SplitLandingScreen/SplitLandingScreen"
import { DonateLanding } from "./ui/donate/DonateLanding/DonateLanding"
import { DonateScreen } from "./ui/donate/DonateScreen/DonateScreen"
import { DonationLookup } from "./ui/donate/DonationLookup/DonationLookup"
import { NonContactRequestsScreen } from "./ui/requests/NonContactRequestsScreen"
import { BugReportsScreen } from "./ui/settings/BugReportsScreen/BugReportsScreen"
import { BUG_REPORTS_PATH } from "./ui/settings/settingsPaths"
import { RequestPayer } from "./ui/splits/SharePaySheet/SharePaySheet"
import { RequestsScreen } from "./ui/activity/RequestsScreen/RequestsScreen"
import {
  NON_CONTACT_REQUESTS_PATH,
  REQUESTS_PATH,
} from "@obsidion/wallet-features/requests/nonContactView"
import { DepositRoute } from "./ui/deposit/DepositRoute/DepositRoute"
import { ReceiveScreen } from "./ui/receive/ReceiveScreen/ReceiveScreen"
import { PaylinksScreen } from "./ui/wallet/PaylinksScreen/PaylinksScreen"
import { PayWaysScreen } from "./ui/payDetails/PayWaysScreen/PayWaysScreen"
import { SplitFormScreen } from "./ui/splits/SplitFormScreen/SplitFormScreen"
import { SplitScreen } from "./ui/splits/SplitScreen/SplitScreen"
import { RequestLinkScreen } from "./ui/splits/RequestLinkScreen/RequestLinkScreen"
import { ContactsScreen } from "./ui/contacts/ContactsScreen/ContactsScreen"
import { SendScreen } from "./ui/contacts/SendScreen/SendScreen"
import { ContactDetailScreen } from "./ui/activity/ContactDetailScreen/ContactDetailScreen"
import { ContactPayScreen } from "./ui/contacts/ContactPayScreen/ContactPayScreen"
import { ConnectReceiveScreen } from "./ui/contacts/ConnectReceiveScreen/ConnectReceiveScreen"
import { hasConnectStash, stashInboundConnect } from "@obsidion/wallet-features/connectStash"
import { tabStash } from "./platform/storage/tabStash"
import { WithdrawMethodScreen } from "./ui/withdraw/WithdrawMethodScreen/WithdrawMethodScreen"
import { OldVersionWithdrawScreen } from "./ui/withdraw/OldVersionWithdrawScreen/OldVersionWithdrawScreen"
import { ChooseTransactions } from "./ui/activity/ChooseTransactions/ChooseTransactions"
import { MigrationDetectionMount } from "./ui/migration/MigrationDetectionMount/MigrationDetectionMount"
import { useSession, useSessionKey } from "./session/session"
import { WithdrawFlow } from "./ui/withdraw/WithdrawFlow/WithdrawFlow"
import { useBridgeOutRoutes } from "./ui/withdraw/useWithdrawChains"
import type { WithdrawFlowEntry } from "@obsidion/wallet-features/withdrawEntry"
import { getDesktopSettingsPath } from "./platform/desktopBridge"
import { AppShell, SidebarLayout } from "./ui/shell/AppShell/AppShell"
import { PortfolioScreen } from "./ui/portfolio/PortfolioScreen/PortfolioScreen"
import { PaymentsScreen } from "./ui/payments/PaymentsScreen/PaymentsScreen"
import { PAYLINKS_PATH, PAYMENTS_PATH } from "./ui/shell/navPaths"
import { InvestScreen } from "./ui/invest/InvestScreen/InvestScreen"
import { InvestAssetScreen } from "./ui/invest/InvestAssetScreen/InvestAssetScreen"
import { ActivityDetailHost } from "./ui/activity/ActivityDetailHost/ActivityDetailHost"
import { AssetActivity } from "./ui/activity/AssetActivity/AssetActivity"
import { InvestActivity } from "./ui/activity/InvestActivity/InvestActivity"
import { PotsScreen } from "./ui/pots/PotsScreen/PotsScreen"
import { BakedProfileNotice, CustomProfileNotice } from "./ui/shell/ConfigNotice"
import { BootErrorScreen } from "./ui/shell/BootErrorScreen"
import { PreBootRouterBridge, type PreBoot } from "./session/preBoot"
import { BootStarter, BootSplash, PxeBootProvider, usePxeBoot } from "./ui/shell/PxeBoot/PxeBoot"
import type { PxeBootTarget } from "./platform/wallet"
import { Opened } from "./ui/parts/useScreenFlow"
import { WagmiProvider } from "wagmi"
import { QueryClientProvider } from "@tanstack/react-query"
import { RainbowKitProvider } from "@rainbow-me/rainbowkit"
import { RainbowKitModalLayer } from "./ui/shell/RainbowKitModalLayer/RainbowKitModalLayer"
import "@rainbow-me/rainbowkit/styles.css"
import "./ui/deposit/rainbowkit.css"
import { rainbowkitLightCss, rainbowkitTheme } from "./session/wagmi"

// The profiling overlay and everything it pulls in (canvas waterfall, the interceptors) sit behind
// a literal env comparison, so a default build folds this to null and never emits the chunk. The
// flag has to be spelled inline here rather than imported: a re-exported const does not fold
// across modules, and the dead lazy import is emitted as a chunk anyway (src/profiling/README.md).
const ProfilePanel =
  import.meta.env.VITE_PROFILER === "true"
    ? lazy(() => import("./profiling/ProfilePanel").then((m) => ({ default: m.ProfilePanel })))
    : null
// Dev `/dev/mock/<area>/<name>` pages; a production build folds this to null and drops the chunk.
const DevMock = import.meta.env.DEV
  ? lazy(() => import("./app/devRoutes").then((m) => ({ default: m.DevMock })))
  : null
const OnboardingMockList = import.meta.env.DEV
  ? lazy(() => import("./app/devRoutes").then((m) => ({ default: m.OnboardingMockList })))
  : null
import { ActivityScreen } from "./ui/activity/ActivityScreen/ActivityScreen"
import { WalletScreen } from "./ui/wallet/WalletScreen/WalletScreen"
import { SavingsScreen } from "./ui/savingsAccount/SavingsScreen/SavingsScreen"
import { EarningsCalculatorScreen } from "./ui/savingsAccount/EarningsCalculatorScreen/EarningsCalculatorScreen"
import { NotFoundScreen } from "./ui/shell/NotFoundScreen/NotFoundScreen"
import { SettingsScreen } from "./ui/settings/SettingsScreen"
import { LeaveGuard } from "./ui/operations/LeaveGuard/LeaveGuard"
import { KeepOpenNotice } from "./ui/operations/KeepOpenNotice/KeepOpenNotice"
import { NoticeSlot } from "./ui/shell/AppShell/noticeSlot"
import type { DeviceState } from "./platform/storage/deviceKeys"
import type { PageFacts } from "@obsidion/wallet-features/flows/pageChain"

/** What the active tab hands the app once it may run the wallet. */
export interface ActiveTabBoot {
  /** The one node client, handed to everything that needs one. */
  node: AztecNode
  pxeBoot: PxeBootTarget
}

/**
 * Everything the provider tree needs, created on the App's first render (not
 * at module import) so a config error renders through the error boundary in
 * `main.tsx` instead of white-screening. References stay stable for the app's
 * lifetime.
 */
function createAppServices(
  node: AztecNode,
  device: ReadonlyStore<DeviceState>,
  { config }: PageFacts,
  analytics: Analytics,
) {
  // Bound before first render so even pre-route events (PXE boot) are consent-gated.
  analytics.bindConsent(() => device.get().analyticsConsent)
  wireTxTimingAnalytics(analytics)
  setPerfLogFlag(proveTxPerfLogsEnabled)
  return { config, node }
}

/** The PXE and the contract service are up. Demo mode never boots a PXE, so it has no service. */
function useBootReady(): boolean {
  const demoMode = useDemoMode()
  const session = useSession()
  const { bootStatus } = usePxeBoot(session.page)
  const contractService = useStore(session.contractService, serviceStatus)
  return bootStatus === "ready" && (contractService === "ready" || demoMode.active())
}

/**
 * Holds a surface until the PXE and the contract service are up. BootStarter wants the wallet on
 * each route that needs it, and a pay page's "Pay with zk.money" wants it before its signup shows.
 */
export function BootHold() {
  const session = useSession()
  const { page } = session
  const { bootStatus, bootError, retryBoot } = usePxeBoot(page)
  const ready = useBootReady()
  if (bootStatus === "error")
    return (
      <BootErrorScreen
        stopped={bootError}
        onRetry={retryBoot}
        walletOpen
        config={page.config}
        session={session}
      />
    )
  if (!ready) return <BootSplash />
  return <Outlet />
}

/**
 * Starts the session's token and TEE signer under the wallet and paylink surfaces that need them.
 * Onboarding stays out on purpose: the token's PXE work alongside the sponsored account-setup tx
 * starves the single-threaded browser PXE, which hangs onboarding on slower machines. A signup a
 * payment link funds is the exception: its claim needs them, so the link page and ClaimRoute start
 * them too.
 *
 * They wait for the boot: before the contract service exists the TEE signer source has no oxide
 * client to load from.
 */
export function AssetGate() {
  const ready = useBootReady()
  const { assetsWanted } = useSession()
  const sessionKey = useSessionKey()
  return (
    <>
      <Outlet />
      {ready && <Opened key={sessionKey} fire={() => assetsWanted.set(true)} />}
    </>
  )
}

/**
 * Wallet routes require an entered identity (a name is NOT required — nameless accounts are
 * prompted to register from Home). It reads loaded stores, so this sits above BootHold: a visitor
 * without one is routed without waiting on the PXE. A tag drawn for this tab's signup lets the
 * visitor in to Home, which hosts the signup until the passkey exists. A visitor a retired
 * rollup's session names goes to /enter, which signs it in from that session's key.
 */
export function WalletEntryGate() {
  const ready = useBootReady()
  const session = useSession()
  const draft = useStore(session.signup.state, (s) => s.drawnOffer)
  const device = useStore(session.device)
  const entered = enteredIdentity(
    useStore(session.identity),
    device.passkeyMap,
    session.page.config.rpId,
  )
  if (entered === null && !draft)
    return (
      <>
        <Navigate to={session.auth.retiredSession() ? "/enter" : "/claim"} replace />
        {/* The redirect is no first screen: the boot screen holds until /claim's own wait. */}
        {!ready && <BootSplash />}
      </>
    )
  return <Outlet />
}

/** Home before any passkey: the drawn tag waits for keep-or-choose, and the signup runs from it. */
function DraftHome({ tag }: { tag: string }) {
  const location = useLocation()
  if (location.pathname !== "/") return <Navigate to="/" replace />
  return <OnboardingScreen embedded draftTag={tag} />
}

function WalletGate() {
  const location = useLocation()
  const session = useSession()
  const claimPending = useNameClaimPending(session)
  const draft = useStore(session.signup.state, (s) => s.drawnOffer)
  const { passkeyMap } = useStore(session.device)
  const entered = enteredIdentity(useStore(session.identity), passkeyMap, session.page.config.rpId)
  if (entered === null && draft) return <DraftHome tag={draft} />
  // A stashed inbound connect replays once the gates pass — e.g. after onboarding routed
  // away from /connect. The stash is consume-once, so this fires at most one redirect. While the
  // name claim is pending, /connect goes back to Home, so the replay waits for the claim.
  if (!claimPending && location.pathname !== "/connect" && hasConnectStash(tabStash)) {
    return <Navigate to="/connect" replace />
  }
  return (
    <UnlockGate>
      <Outlet />
      {/* Last so the upgrade dialog stacks above route-level sheets. */}
      <MigrationDetectionMount
        transactions={(onClose) => <ChooseTransactions onClose={onClose} />}
      />
    </UnlockGate>
  )
}

/** Until the tag is claimed on L1 a connect goes to Home, which shows the activation progress. */
function ClaimPendingGate() {
  const session = useSession()
  if (useNameClaimPending(session)) return <Navigate to="/" replace />
  return <Outlet />
}

/**
 * A route that starts `action`, gated by {@link actionVerdict} on the attempt, with the reason:
 * a nameless account is asked for a name, one whose registration has yet to reach the rollup waits
 * for it, and one that must upgrade goes to Home with the upgrade sheet titled for the action.
 * A sponsored action waits while a backup passkey rotation moves the balance, and a new link while
 * a backup passkey add has yet to switch the account. A registered account spends a few seconds
 * checking on every cold load, so that reads as loading.
 */
export function ActionGate({ action }: { action: WalletAction }) {
  const verdict = useActionVerdict(useSession(), action, useDemoMode().active())
  const { pace } = useSession().page
  switch (verdict) {
    case "open":
      return <Outlet />
    case "holding":
    case "checking":
      return <BootSplash inShell />
    case "upgrade":
      return <UpgradeFirst action={action} to="/" />
    case "refund":
      return <OldVersionWithdrawScreen pace={pace} />
    case "home":
      return <Navigate to="/" replace />
    case "moving":
      return <BalanceMovingScreen />
    case "backup":
      return <LinkWaitsScreen />
    default:
      return <NameRequiredScreen pending={verdict === "registering"} />
  }
}

/** Leaves an action's route for `to`, asking for the upgrade first. */
function UpgradeFirst({ action, to }: { action: WalletAction; to: string }) {
  return (
    <>
      <Navigate to={to} replace />
      <Opened key={action} fire={() => openMigrationDialog({ action })} />
    </>
  )
}

/**
 * A contact's page with its Send flow as a child route, so opening Send keeps the page mounted.
 * Send is gated like the action routes, except that the check never holds the modal: the flow
 * keeps Confirm disabled until it answers. An upgrade to make leaves Send for the contact's page.
 */
export function ContactRoute() {
  const location = useLocation()
  const verdict = useActionVerdict(useSession(), "send", useDemoMode().active())
  const pay = useOutlet()
  if (pay && verdict === "upgrade")
    return <UpgradeFirst action="send" to={location.pathname.replace(/\/send\/?$/, "")} />
  if (pay && (verdict === "registering" || verdict === "name")) {
    return <NameRequiredScreen pending={verdict === "registering"} />
  }
  if (pay && verdict === "moving") return <BalanceMovingScreen />
  return (
    <>
      {!(pay && overSend(location)) && <ContactDetailScreen />}
      {pay}
    </>
  )
}

/** A contact's Send opened from Send, not from the contact's page, sits over Send. */
const overSend = (location: { state: unknown }) =>
  (location.state as { from?: string } | null)?.from !== "detail"

/**
 * Send, and the contacts' routes it opens Send over, as one layout: Send stays mounted under the
 * sheet a pick opens, so nothing behind it moves or reloads.
 */
function SendHost() {
  const location = useLocation()
  const verdict = useActionVerdict(useSession(), "send", useDemoMode().active())
  const onSend = useMatch("/send") !== null
  const contactSend = useMatch("/contacts/:idOrTag/send") !== null
  const gated =
    verdict === "upgrade" || verdict === "registering" || verdict === "name" || verdict === "moving"
  const show = onSend || (contactSend && overSend(location) && !gated)
  return (
    <>
      {show && <SendPage />}
      <Outlet />
    </>
  )
}

/** Send, with the withdrawal to a saved wallet it opens over itself. */
function SendPage() {
  const session = useSession()
  const bridge = useBridgeOutRoutes()
  const [withdrawTo, setWithdrawTo] = useState<WithdrawFlowEntry>()
  return (
    <>
      <SendScreen openWithdraw={setWithdrawTo} />
      {withdrawTo && bridge.routesKnown && (
        <WithdrawFlow
          entry={withdrawTo}
          routes={bridge.routes}
          l1ChainId={session.page.config.l1ChainId}
          onClose={() => setWithdrawTo(undefined)}
        />
      )}
    </>
  )
}

/**
 * New paylink as a modal over the page that opened it, named in route state, so Paylinks, Payments
 * and Accounts stay behind it; Send, when no page is named.
 */
function NewLinkRoute() {
  const from = newLinkOpener(useLocation().state)
  return (
    <>
      {from === PAYLINKS_PATH ? (
        <PaylinksScreen />
      ) : from === PAYMENTS_PATH ? (
        <PaymentsScreen />
      ) : from === "/" ? (
        <PortfolioScreen />
      ) : (
        <SendPage />
      )}
      <NewLinkScreen />
    </>
  )
}

/**
 * The page's sheet overlay. While Home's deposit sheet is asked for and has yet to mount, it holds
 * a loader, so the sheet a signup leaves and the deposit that follows are one sheet.
 */
function SheetHost({ children }: { children: ReactNode }) {
  const { page } = useSession()
  const asked = useStore(page.depositSheet)
  const leaving = useStore(page.leaving)
  return (
    <ModalHost
      label={signupCopy.sheetLabel}
      pending={
        asked &&
        leaving === "no" && (
          <Modal
            variant="bare"
            step="preparing"
            className={`ww-deposit-warning ww-deposit-sheet ${flowStyles.card}`}
            onClose={() => page.depositSheet.set(false)}
          >
            <OnboardingSpinnerBody label={signupCopy.busyLabel.preparing} />
          </Modal>
        )
      }
    >
      {children}
    </ModalHost>
  )
}

/** The wallet's router, opening on any route the pre-boot screen went to. */
function AppRouter({ preBoot, children }: { preBoot: PreBoot; children: ReactNode }) {
  useState(() => preBoot.applyNavigation())
  return (
    <BrowserRouter>
      <PreBootRouterBridge preBoot={preBoot} />
      {children}
    </BrowserRouter>
  )
}

const failure = (state: ServiceState<unknown>) =>
  state.status === "failed" ? state.error : undefined

export function App({ boot, activeTab }: { boot: PageBoot; activeTab: ActiveTabBoot }) {
  const session = useSession()
  const { contractService, device, page } = session
  const analytics = useAnalytics()
  const [services] = useState(() => createAppServices(activeTab.node, device, page, analytics))
  const [noticeSlot, setNoticeSlot] = useState<HTMLElement | null>(null)
  // Stash an inbound /connect packet before any gate redirect can drop the fragment.
  useState(() => stashInboundConnect(window.location, window.history, tabStash))
  const serviceFailure = useStore(contractService, failure)
  const gateFailure = useStore(page.manifestGate, failure)
  // The error boundary renders a failed service, or a mainnet manifest the client refused.
  if (serviceFailure) throw serviceFailure
  if (gateFailure) throw gateFailure
  return (
    // No reconnect on load: a session reads no wallet until the user connects.
    <WagmiProvider config={boot.page.wagmi} reconnectOnMount={false}>
      <QueryClientProvider client={page.queryClient}>
        <RainbowKitProvider theme={rainbowkitTheme} modalSize="compact">
          <style>{rainbowkitLightCss}</style>
          <RainbowKitModalLayer l1Wallet={page.l1Wallet}>
            <LeaveGuard tab={page.tabState} />
            <KeepOpenNotice slot={noticeSlot} />
            {ProfilePanel && (
              <Suspense fallback={null}>
                <ProfilePanel />
              </Suspense>
            )}
            <NoticeSlot.Provider value={setNoticeSlot}>
              <PxeBootProvider pxeBoot={activeTab.pxeBoot} page={page}>
                <AppRouter preBoot={boot.page.preBoot}>
                  <BootStarter wantWallet={page.wantWallet} />
                  {/* L1 address screening (withdraw recipient, deposit EOA, registration payer) on every route. */}
                  <SheetHost>
                    <ScanNavigationProvider>
                      <ScreeningProvider screenings={page.screening}>
                        <Routes>
                          <Route
                            element={
                              <AppShell
                                notice={
                                  boot.bootedFromBakedProfile && boot.bakedProfile ? (
                                    <BakedProfileNotice
                                      publishedAt={boot.bakedProfile.publishedAt}
                                      forced={boot.bakedProfile.forced}
                                      expired={boot.bakedProfile.expired}
                                      settingsPath={getDesktopSettingsPath() ?? undefined}
                                      session={session}
                                    />
                                  ) : boot.customProfileUrl ? (
                                    <CustomProfileNotice
                                      url={boot.customProfileUrl}
                                      settingsPath={getDesktopSettingsPath() ?? undefined}
                                    />
                                  ) : undefined
                                }
                              />
                            }
                          >
                            {/* The pay page, and the older request-link entry. The SIPA pay-QR paints
                      before the PXE is up; the accountless right pane nests the /claim wizard. */}
                            {["pay/:tag", "request", "r"].map((path) => (
                              <Route
                                key={path}
                                path={path}
                                element={
                                  <RequestLandingScreen
                                    node={services.node}
                                    chainIdentity={
                                      activeTab.pxeBoot.kind === "pxe"
                                        ? activeTab.pxeBoot.identity
                                        : undefined
                                    }
                                  />
                                }
                              >
                                <Route element={<BootHold />}>
                                  <Route index element={<OnboardingScreen embedded />} />
                                </Route>
                              </Route>
                            ))}
                            {/* A split bill's link: a payer picks their share and pays it. */}
                            {["split", "s"].map((path) => (
                              <Route
                                key={path}
                                path={path}
                                element={
                                  <SplitLandingScreen
                                    node={services.node}
                                    chainIdentity={
                                      activeTab.pxeBoot.kind === "pxe"
                                        ? activeTab.pxeBoot.identity
                                        : undefined
                                    }
                                  />
                                }
                              >
                                <Route element={<BootHold />}>
                                  <Route index element={<OnboardingScreen embedded />} />
                                </Route>
                              </Route>
                            ))}
                            {/* A donation link: public, and a visitor signs up from it. */}
                            <Route path="d" element={<DonateLanding />}>
                              <Route element={<BootHold />}>
                                <Route index element={<OnboardingScreen embedded />} />
                              </Route>
                            </Route>
                            {DevMock && (
                              <Route
                                path="dev/mock/pay/:name?"
                                element={
                                  <Suspense fallback={null}>
                                    <DevMock
                                      area="pay"
                                      node={services.node}
                                      chainIdentity={
                                        activeTab.pxeBoot.kind === "pxe"
                                          ? activeTab.pxeBoot.identity
                                          : undefined
                                      }
                                    />
                                  </Suspense>
                                }
                              />
                            )}
                            {/* BootHold PXE-gates each surface. */}
                            <Route>
                              {/* Onboarding starts no token, except the resume of a registration a
                        payment link funds (ClaimRoute). The signup wizard is
                        full-bleed (it carries its own invitation chrome). */}
                              <Route element={<BootHold />}>
                                <Route path="claim/:handle?" element={<ClaimRoute />} />
                                <Route path="enter" element={<EnterAppScreen />} />
                              </Route>
                              {OnboardingMockList && (
                                <Route
                                  path="dev/mock/onboarding"
                                  element={
                                    <Suspense fallback={null}>
                                      <OnboardingMockList />
                                    </Suspense>
                                  }
                                />
                              )}
                              {/* Wallet + paylink surfaces start the token and its co-signer. */}
                              <Route element={<AssetGate />}>
                                {/* Wallet surface: desktop sidebar shell; requires a claimed identity +
                          unlocked MSK (WalletGate renders the unlock pane inside the shell). */}
                                <Route element={<WalletEntryGate />}>
                                  <Route element={<BootHold />}>
                                    {/* A dapp embeds this in an iframe (wallet-sdk); no sidebar shell. */}
                                    <Route element={<WalletGate />}>
                                      <Route path="dapp" element={<DappConnectScreen />} />
                                    </Route>
                                    <Route
                                      element={
                                        <SidebarLayout
                                          mobilePageHeaderPaths={[
                                            "/connect",
                                            "/contacts/:idOrTag/*",
                                            "/receive",
                                            "/splits/*",
                                            "/pay-ways",
                                          ]}
                                          enablePhoneScan
                                        />
                                      }
                                    >
                                      <Route element={<WalletGate />}>
                                        <Route index element={<PortfolioScreen />} />
                                        {DevMock && (
                                          <Route
                                            path="dev/mock/home/:name?"
                                            element={
                                              <Suspense fallback={null}>
                                                <DevMock area="home" node={services.node} />
                                              </Suspense>
                                            }
                                          />
                                        )}
                                        <Route path="wallet" element={<WalletScreen />} />
                                        <Route path="payments" element={<PaymentsScreen />} />
                                        <Route path="savings" element={<SavingsScreen />} />
                                        <Route
                                          path="savings/calculator"
                                          element={<EarningsCalculatorScreen />}
                                        />
                                        <Route
                                          path="invest"
                                          element={
                                            <ActivityDetailHost>
                                              <InvestScreen
                                                openMigrationDialog={openMigrationDialog}
                                                activity={<InvestActivity />}
                                              />
                                            </ActivityDetailHost>
                                          }
                                        />
                                        <Route
                                          path="invest/:assetId"
                                          element={
                                            <ActivityDetailHost>
                                              <InvestAssetScreen
                                                openMigrationDialog={openMigrationDialog}
                                                activity={(line) => <AssetActivity line={line} />}
                                              />
                                            </ActivityDetailHost>
                                          }
                                        />
                                        <Route path="pots" element={<PotsScreen />} />
                                        <Route path="settings" element={<SettingsScreen />} />
                                        <Route
                                          path={BUG_REPORTS_PATH}
                                          element={<BugReportsScreen />}
                                        />
                                        <Route path="activity" element={<ActivityScreen />} />
                                        <Route path="paylinks" element={<PaylinksScreen />} />
                                        <Route element={<ActionGate action="receive" />}>
                                          <Route path="receive" element={<ReceiveScreen />} />
                                        </Route>
                                        {/* A picker: each way out is gated on its own. */}
                                        <Route element={<SendHost />}>
                                          <Route path="send" element={null} />
                                          <Route
                                            path="contacts/:idOrTag"
                                            element={<ContactRoute />}
                                          >
                                            <Route
                                              path="send"
                                              element={<ContactPayScreen mode="send" />}
                                            />
                                          </Route>
                                        </Route>
                                        <Route path="contacts" element={<ContactsScreen />} />
                                        <Route element={<ActionGate action="requests" />}>
                                          <Route
                                            path={REQUESTS_PATH}
                                            element={<RequestsScreen />}
                                          />
                                          <Route
                                            path={NON_CONTACT_REQUESTS_PATH}
                                            element={
                                              <NonContactRequestsScreen Payer={RequestPayer} />
                                            }
                                          />
                                          <Route path="pay-ways" element={<PayWaysScreen />} />
                                          <Route path="splits/new" element={<SplitFormScreen />} />
                                          <Route path="splits/:index" element={<SplitScreen />} />
                                          <Route
                                            path="request-links/:id"
                                            element={<RequestLinkScreen />}
                                          />
                                        </Route>
                                        <Route element={<ClaimPendingGate />}>
                                          <Route
                                            path="connect"
                                            element={<ConnectReceiveScreen />}
                                          />
                                        </Route>
                                        <Route element={<ActionGate action="deposit" />}>
                                          <Route path="deposit" element={<DepositRoute />} />
                                          {DevMock && (
                                            <Route
                                              path="dev/mock/deposit/:name?"
                                              element={
                                                <Suspense fallback={null}>
                                                  <DevMock area="deposit" node={services.node} />
                                                </Suspense>
                                              }
                                            />
                                          )}
                                        </Route>
                                        <Route element={<ActionGate action="link" />}>
                                          <Route path="links/new" element={<NewLinkRoute />} />
                                        </Route>
                                        <Route element={<ActionGate action="withdraw" />}>
                                          <Route path="withdraw" element={<WithdrawMethodScreen />}>
                                            <Route index element={null} />
                                            <Route path="fresh" element={null} />
                                            <Route path="bridge" element={null} />
                                            <Route path="etherfi" element={null} />
                                          </Route>
                                          {DevMock && (
                                            <Route
                                              path="dev/mock/withdraw/:name?"
                                              element={
                                                <Suspense fallback={null}>
                                                  <DevMock area="withdraw" node={services.node} />
                                                </Suspense>
                                              }
                                            />
                                          )}
                                        </Route>
                                      </Route>
                                    </Route>
                                    {/* A donation from an unlocked account: full-bleed, no sidebar. */}
                                    <Route element={<WalletGate />}>
                                      <Route element={<ActionGate action="withdraw" />}>
                                        <Route
                                          path="d/give"
                                          element={
                                            <DonationLookup>
                                              {(found) => <DonateScreen {...found} />}
                                            </DonationLookup>
                                          }
                                        />
                                      </Route>
                                    </Route>
                                  </Route>
                                </Route>
                                {/* Link view is identity-free but needs the token or co-signer to claim. */}
                                <Route element={<BootHold />}>
                                  <Route path="link" element={<LinkViewScreen />} />
                                  {/* The zk.money apex's short paylink path. */}
                                  <Route path="p" element={<LinkViewScreen />} />
                                </Route>
                              </Route>
                            </Route>
                            {/* Unknown routes: branded 404 outside the PXE gate — no boot splash for a dead URL. */}
                            <Route path="*" element={<NotFoundScreen />} />
                          </Route>
                        </Routes>
                      </ScreeningProvider>
                    </ScanNavigationProvider>
                  </SheetHost>
                </AppRouter>
                {/* The page's error modal: every report a catch block raises shows here. */}
                <ErrorModalHost network={page.config.network} clock={page} />
              </PxeBootProvider>
            </NoticeSlot.Provider>
          </RainbowKitModalLayer>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  )
}
