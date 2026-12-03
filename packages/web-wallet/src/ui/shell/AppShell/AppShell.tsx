import {
  AccountPill,
  DropdownMenu,
  PrimaryGradientButton,
  SideNav,
  SideNavExpandable,
  SideNavFooterCard,
  SideNavItem,
  TabBar,
  TopBar,
  TopNavIconButton,
  ZkMoneyRoot,
  type IconName,
} from "@obsidion/web-ds"
import { useCallback, useRef, useState, type ReactNode } from "react"
import { Outlet, matchPath, useLocation, useNavigate } from "react-router-dom"
import { AnalyticsConsentPrompt } from "../../onboarding/AnalyticsConsentModal/AnalyticsConsentModal"
import { useRegistrationDepositOwed } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../../parts/useScreenFlow"
import type { WalletAction } from "@obsidion/wallet-features/actionGate"
import { useTagUnpicked } from "@obsidion/wallet-features/flows/onboarding/useTagUnpicked"
import { TagSearchBar } from "../../contacts/TagSearchBar"
import { enteredIdentity } from "../../../session/account"
import { LogoutPrompt, type LogoutKind } from "../../identity/LogoutPrompt/LogoutPrompt"
import {
  isLogoutBlockedByRegistration,
  isTagPresentationPending,
  NO_SERVICE,
  serviceStatus,
  WalletError,
} from "@obsidion/front-core"
import { useTagPresentationPending } from "@obsidion/wallet-features/flows/registration/useRegistrationEscalated"

import { useOpenSession, useSession } from "../../../session/session"
import { getDesktopL1Bridge } from "../../../platform/desktopBridge"
import { saveSetting } from "../../../platform/storage/deviceKeys"
import { ScannerModal } from "../../scan/ScannerModal/ScannerModal"
import { scanPayload } from "@obsidion/wallet-features/flows/scan/scanPayload"
import { useScanNavigation } from "../../scan/ScanNavigation"
import { useScanShare } from "../../scan/useScanShare"
import { BrandLockup } from "../../parts/BrandLockup"
import { FeedbackModal } from "../../parts/FeedbackModals"
import { BootSplash } from "../PxeBoot/PxeBoot"
import { BOOT_ERROR_LAYOUT } from "../BootErrorScreen"
import logoutCopy from "@obsidion/wallet-features/identity/logout.copy"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { useNotificationsPanelOpen } from "../NotificationsPanel/NotificationsPanel"
import { NotificationsBell } from "../NotificationsBell/NotificationsBell"
import { useStore } from "@obsidion/front-core/react"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useOpenDeposit } from "../../deposit/useOpenDeposit"
import { useDemoMode } from "../../../dev/demoFlag"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { useReceivedRequestCount } from "../../requests/receivedRequestCount"
import { NonContactRequestsBadge } from "../../requests/NonContactRequestsScreen"
import { createContext, useContext, useMemo } from "react"
import {
  ACTIVITY_PATH,
  CONTACTS_PATH,
  INVEST_PATH,
  PAYMENTS_PATH,
  PORTFOLIO_PATH,
  SAVINGS_PATH,
  WALLET_PATH,
} from "../navPaths"
import "../shell.css"
import styles from "./AppShell.module.css"
import copy from "./AppShell.copy"
import { fmt } from "../../../lib/fmt"
import { useDomEffect, useDomLayoutEffect } from "../../parts/useDomEffect"
import { activePath } from "./activePath"
import { NoticeSlot } from "./noticeSlot"
import { HeaderSlot } from "./headerSlot"

/**
 * Root frame: dark canvas at full viewport width. Layout comes from the nested layouts below.
 * `notice` is a persistent strip every route shares (inside the design-system root, so it is
 * styled like the rest of the wallet).
 */
export function AppShell({ notice }: { notice?: ReactNode }) {
  // Every route reads the session, which boot opens before the first render.
  const open = useOpenSession() !== null
  return (
    <ShellRoot>
      {notice}
      {open ? <LeaveHold /> : <BootSplash />}
    </ShellRoot>
  )
}

/**
 * The routes, off screen from a sign-out's commit to the reload: none may react to it. A shutdown
 * that gave up shows its own retry, which stays once its report is dismissed.
 */
function LeaveHold() {
  const { leaving } = useSession()
  const state = useStore(leaving)
  if (state === "no") return <Outlet />
  if (state !== "stuck") return <BootSplash />
  return (
    <div role="alert" data-testid="leave-stuck" style={BOOT_ERROR_LAYOUT}>
      <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
        {errorCatalog["identity.logoutFailed"].words}
      </span>
      <PrimaryGradientButton
        title={logoutCopy.retry}
        testId="leave-retry"
        onClick={() => leaving.set("stopping")}
      />
    </div>
  )
}

export function ShellRoot({ children }: { children: ReactNode }) {
  return (
    <ZkMoneyRoot flush style={{ minHeight: "100dvh" }}>
      {children}
    </ZkMoneyRoot>
  )
}

type NavItem = { label: string; icon: IconName; path: string }

const NAV = {
  portfolio: { label: copy.nav.portfolio, icon: "home-3-line", path: PORTFOLIO_PATH },
  wallet: { label: copy.nav.wallet, icon: "wallet-line", path: WALLET_PATH },
  payments: { label: copy.nav.payments, icon: "add-large-line", path: PAYMENTS_PATH },
  requests: { label: copy.nav.requests, icon: "arrow-up-down-line", path: REQUESTS_PATH },
  savings: { label: copy.nav.savings, icon: "line-chart-line", path: SAVINGS_PATH },
  invest: { label: copy.nav.invest, icon: "coins-line", path: INVEST_PATH },
  activity: { label: copy.nav.activity, icon: "history-line", path: ACTIVITY_PATH },
  contacts: { label: copy.nav.contacts, icon: "contacts-book-line", path: CONTACTS_PATH },
  settings: { label: copy.nav.settings, icon: "settings", path: "/settings" },
} satisfies Record<string, NavItem>
/** Phone tab bar (Figma 3263:2289). The Payments page itself is in the desktop side nav only. */
const NAV_TABS: NavItem[] = [NAV.portfolio, NAV.wallet, NAV.savings, NAV.invest, NAV.activity]
/** Wallet's own pages, under it in the navigation. */
const WALLET_PAGES: readonly string[] = [WALLET_PATH, PAYMENTS_PATH, REQUESTS_PATH]
/** How far the page slides under the phone header before its glass is whole. */
const GLASS_RAMP = 24
/** Routes that move money: with a name still waiting for its deposit they lead to Deposit. */
const ACTIVATION_GATED: ReadonlySet<string> = new Set([REQUESTS_PATH])
/**
 * Nav items that start an action. A press on one never waits in the upgrade sheet: its route, or each
 * way out of the Send picker, waits for the check.
 */
const NAV_ACTIONS: Record<string, WalletAction> = { [REQUESTS_PATH]: "requests" }

type ShellAction = (event?: { currentTarget: HTMLElement }) => void
export type ShellActions = {
  openReceive: ShellAction
  openScanner: ShellAction
  scannerAvailable: boolean
}
/** The shell's Receive and Scan entry points; a screen rendered alone takes them from a test's fake. */
export const ShellActionsContext = createContext<ShellActions | null>(null)

/** Page headers use the same Receive and Scan entry points as the shell. */
export function useShellActions(): ShellActions {
  const actions = useContext(ShellActionsContext)
  if (!actions) throw new WalletError("invariant", "Shell actions require SidebarLayout")
  return actions
}

/** Wallet navigation and the responsive header around guarded routes. */
/** What names a control to a person: its label, else its text. */
const controlName = (control: Element) =>
  control.getAttribute("aria-label") ?? control.textContent?.trim() ?? null

export function SidebarLayout({
  mobilePageHeaderPaths = [],
  enablePhoneScan = false,
}: {
  mobilePageHeaderPaths?: readonly string[]
  enablePhoneScan?: boolean
}) {
  const demoMode = useDemoMode()
  const navigate = useNavigate()
  const location = useLocation()
  const session = useSession()
  const identityView = useStore(session.identity)
  const identity = identityView.value
  const { passkeyMap } = useStore(session.device)
  const tagPending = useTagPresentationPending(session)
  const awaitingActivation = useRegistrationDepositOwed(session)
  // A route that moves money leads, while the name waits for its deposit, where the deposit does.
  const depositRoute = useStore(session.owedRegistration, selectDepositRoute)
  const openDeposit = useOpenDeposit()
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  // An unpicked drawn tag is never shown: no account button and no share.
  const unpicked = useTagUnpicked(session)
  const active = activePath(location.pathname)
  const phone = usePhoneLayout()
  const requestCount = useReceivedRequestCount()
  const [notificationsOpen, setNotificationsOpen] = useNotificationsPanelOpen()
  const [logoutPrompt, setLogoutPrompt] = useState<LogoutKind | null>(null)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const analyticsConsent = useStore(session.device, (s) => s.analyticsConsent)
  const main = useRef<HTMLElement>(null)
  const header = useRef<HTMLDivElement>(null)
  const handoff = useScanNavigation()
  // Same unlock condition as UnlockGate: the bell must not surface stored notifications
  // above the locked pane.
  const unlocked =
    useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready" || demoMode.active()
  const pageHeader =
    phone && unlocked && mobilePageHeaderPaths.some((path) => matchPath(path, location.pathname))
  const setNoticeSlot = useContext(NoticeSlot)
  const noticeHost = <div ref={setNoticeSlot} className={styles.noticeHost} />
  const [headerEnd, setHeaderEnd] = useState<HTMLElement | null>(null)
  const [headerLead, setHeaderLead] = useState<HTMLElement | null>(null)
  const headerSlot = useMemo(() => ({ lead: headerLead, end: headerEnd }), [headerLead, headerEnd])
  const headerHost = <div ref={setHeaderEnd} className={styles.headerHost} />
  const scannerAvailable =
    enablePhoneScan &&
    phone &&
    unlocked &&
    !!identity?.handle &&
    !tagPending &&
    !!enteredIdentity(identityView, passkeyMap, session.page.config.rpId) &&
    getDesktopL1Bridge() === null
  const scanShare = useScanShare({
    routeKey: location.key,
    identityKey: identity?.address,
    scanAvailable: scannerAvailable,
    fallback: () => {
      const target = main.current
      if (target) target.tabIndex = -1
      return target
    },
    resolve: async (payload) => {
      const currentIdentity = enteredIdentity(
        session.identity.get(),
        session.device.get().passkeyMap,
        session.page.config.rpId,
      )
      if (
        !currentIdentity?.handle ||
        isTagPresentationPending(session.registrations, currentIdentity) ||
        currentIdentity.address !== identity?.address ||
        currentIdentity.handle !== identity.handle ||
        !(await session.auth.getSecretKey())
      ) {
        return { kind: "error", code: "locked" }
      }
      return scanPayload(payload, {
        ownTag: currentIdentity.handle,
        ownL2Address: currentIdentity.address,
        contacts: session.contacts ? await session.contacts.all() : [],
      })
    },
    onDestination: handoff,
  })
  const receive = useCallback(() => {
    setNotificationsOpen(false)
    if (awaitingActivation) openDeposit()
    // Locked, nothing can tell yet whether the upgrade comes first: the route asks once unlocked.
    else if (!unlocked) navigate("/receive")
    else guard("receive", () => navigate("/receive"))
  }, [awaitingActivation, openDeposit, navigate, setNotificationsOpen, guard, unlocked])
  const openReceive = useCallback<ShellAction>(() => receive(), [receive])
  const openScanShare = scanShare.open
  const openScanner = useCallback<ShellAction>(
    (event) => {
      if (!scannerAvailable) return
      const opener =
        event?.currentTarget ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null)
      setNotificationsOpen(false)
      openScanShare(opener)
    },
    [scannerAvailable, setNotificationsOpen, openScanShare],
  )
  const shellActions = useMemo(
    () => ({ openReceive, openScanner, scannerAvailable }),
    [openReceive, openScanner, scannerAvailable],
  )

  // A new route or a layout change closes the account menu.
  const shellKey = `${location.key}:${phone}`
  const [menuKey, setMenuKey] = useState(shellKey)
  if (menuKey !== shellKey) {
    setMenuKey(shellKey)
    setAccountMenuOpen(false)
  }
  // A new page opens at its top; a change within the page, such as a filter or tab, keeps its place.
  useDomLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0
  }, [location.pathname])
  // The pinned header's glass shows as much as the page has slid under it, so a page that scrolls a
  // few pixels past the screen never flashes it. The page starts one content gap below the header.
  // While the phone's notifications sheet is open, the header has no glass. The scroller carries the
  // amount, so a desktop's scrollbar strip beside the bar takes it too; data-glass draws the glass
  // layer only while there is any.
  useDomLayoutEffect(() => {
    const scroller = main.current
    const bar = header.current
    if ((phone && notificationsOpen) || !scroller || !bar?.parentElement) return
    const start =
      parseFloat(getComputedStyle(bar.parentElement).rowGap) +
      parseFloat(getComputedStyle(bar).marginBottom)
    scroller.style.setProperty("--ww-header-height", `${bar.offsetHeight}px`)
    const update = () => {
      const glass = Math.min(Math.max((scroller.scrollTop - start) / GLASS_RAMP, 0), 1)
      scroller.style.setProperty("--ww-header-glass", `${glass}`)
      bar.toggleAttribute("data-glass", glass > 0)
    }
    update()
    scroller.addEventListener("scroll", update, { passive: true })
    return () => {
      scroller.removeEventListener("scroll", update)
      scroller.style.removeProperty("--ww-header-glass")
      scroller.style.removeProperty("--ww-header-height")
      bar.removeAttribute("data-glass")
    }
  }, [phone, pageHeader, notificationsOpen, location.pathname])
  // Focus lost to a layout switch moves to the same control in the new layout, else to the page.
  const lastFocused = useRef<string | null>(null)
  const laidOut = useRef(phone)
  useDomEffect(() => {
    const record = (event: FocusEvent) => {
      lastFocused.current = controlName(event.target as Element)
    }
    document.addEventListener("focusin", record)
    return () => document.removeEventListener("focusin", record)
  }, [])
  useDomEffect(() => {
    if (laidOut.current === phone) return
    laidOut.current = phone
    if (document.activeElement && document.activeElement !== document.body) return
    const name = lastFocused.current
    const match = [
      ...document.querySelectorAll<HTMLElement>(".ww-shell button, .ww-shell a[href]"),
    ].find((control) => name !== null && controlName(control) === name && control.checkVisibility())
    ;(match ?? main.current)?.focus({ preventScroll: true })
  }, [phone])

  const logOut = () => {
    setNotificationsOpen(false)
    setLogoutPrompt(unlocked && isLogoutBlockedByRegistration(session) ? "blocked" : "confirm")
  }

  /** False when the tab stays as it is, so the tab bar does not buzz. */
  const go = (path: string, { replace = false } = {}) => {
    if (awaitingActivation && ACTIVATION_GATED.has(path)) {
      openDeposit({ replace })
      return active !== activePath(depositRoute)
    }
    const action = NAV_ACTIONS[path]
    if (!action || !unlocked) {
      navigate(path, { replace })
      return true
    }
    let went = false
    guard(
      action,
      () => {
        went = true
        navigate(path, { replace })
      },
      { hold: false },
    )
    return went
  }

  const navItem = (
    item: NavItem,
    extra?: {
      comingSoon?: string
      badge?: ReactNode
      sub?: boolean
      count?: number
      countLabel?: string
    },
  ) => (
    <SideNavItem
      key={item.path}
      icon={item.icon}
      label={item.label}
      selected={active === item.path}
      onClick={() => go(item.path)}
      {...extra}
    />
  )

  const identityLabel = identity
    ? identity.handle
      ? fmt(copy.identity.tag, { handle: identity.handle })
      : fmt(copy.identity.unnamed, { address: identity.address.slice(0, 8) })
    : ""
  const navigation = (
    <SideNav
      variant="rail"
      className="ww-sidebar"
      ariaLabel={copy.primaryNav}
      brand={<BrandLockup />}
      search={<TagSearchBar field placeholder={copy.searchNav} />}
      bottom={
        <>
          {navItem(NAV.activity)}
          {navItem(NAV.contacts, { badge: <NonContactRequestsBadge /> })}
        </>
      }
      footer={
        <SideNavFooterCard
          icon="hearts-fill"
          label={copy.nav.feedback}
          onClick={() => setFeedbackOpen(true)}
        />
      }
    >
      {navItem(NAV.portfolio)}
      <SideNavExpandable
        icon={NAV.wallet.icon}
        label={NAV.wallet.label}
        selected={active === WALLET_PATH}
        childSelected={active === PAYMENTS_PATH || active === REQUESTS_PATH}
        onSelect={() => go(NAV.wallet.path)}
        toggleLabel={copy.nav.walletToggle}
      >
        {navItem({ ...NAV.payments, icon: "exchange-funds-line" }, { sub: true })}
        {navItem(
          { ...NAV.requests, icon: "arrow-up-down-fill" },
          {
            sub: true,
            count: requestCount,
            countLabel: fmt(copy.nav.requestsCount, { count: requestCount }),
          },
        )}
      </SideNavExpandable>
      {navItem(NAV.savings)}
      {navItem(NAV.invest, { comingSoon: copy.nav.comingSoon })}
    </SideNav>
  )

  // The account menu holds Settings and Log out under the plain pill on a desktop. On a phone,
  // under the account button at the start of the top bar, it also holds what the side navigation
  // gives a desktop beyond the tabs: Contacts and Give feedback.
  const account = !unpicked && identity && (
    <DropdownMenu
      id="account-menu"
      ariaLabel={copy.accountMenu}
      open={accountMenuOpen}
      onClose={() => setAccountMenuOpen(false)}
      align={phone ? "start" : "end"}
      items={[
        ...(phone
          ? [
              {
                icon: NAV.contacts.icon,
                label: NAV.contacts.label,
                onSelect: () => go(NAV.contacts.path),
              },
            ]
          : []),
        { icon: "settings", label: copy.nav.settings, onSelect: () => go(NAV.settings.path) },
        ...(phone
          ? [
              {
                icon: "hearts-fill",
                label: copy.nav.feedback,
                onSelect: () => setFeedbackOpen(true),
              },
            ]
          : []),
        { icon: "logout", label: copy.logOut, onSelect: logOut },
      ]}
    >
      {phone ? (
        <TopNavIconButton
          variant="brand"
          icon="user-line"
          ariaLabel={fmt(copy.accountMenuButton, { identity: identityLabel })}
          hasPopup="menu"
          expanded={accountMenuOpen}
          controls={accountMenuOpen ? "account-menu" : undefined}
          onClick={() => setAccountMenuOpen(!accountMenuOpen)}
        />
      ) : (
        <AccountPill
          name={identity.handle ?? `${identity.address.slice(0, 8)}…`}
          domain={identity.handle ? copy.identity.domain : copy.identity.noName}
          chevron
          ariaLabel={fmt(copy.accountMenuButton, { identity: identityLabel })}
          menu={{ expanded: accountMenuOpen, controls: "account-menu" }}
          onClick={() => setAccountMenuOpen(!accountMenuOpen)}
        />
      )}
    </DropdownMenu>
  )

  const receiveButton = !unpicked && (
    <TopNavIconButton
      variant="outline"
      icon="qr-code-line"
      ariaLabel={copy.receiveCode}
      onClick={receive}
    />
  )

  const tabBar = phone && unlocked && !pageHeader && (
    <nav className="ww-tabbar" aria-label={copy.quickNav}>
      <TabBar
        tabs={NAV_TABS.map((item) => ({ name: item.path, label: item.label, icon: item.icon }))}
        activeTab={WALLET_PAGES.includes(active) ? WALLET_PATH : active}
        onTabChange={go}
        gap={0}
        docked
      />
    </nav>
  )

  return (
    <ShellActionsContext.Provider value={shellActions}>
      <HeaderSlot.Provider value={headerSlot}>
        <div className={["ww-shell", tabBar ? "ww-shell--tabbar" : ""].filter(Boolean).join(" ")}>
          <div className="ww-shell__glow" aria-hidden />
          {!phone && navigation}
          <main ref={main} className="ww-main" tabIndex={-1}>
            <div className="ww-content">
              {!pageHeader && (
                <div ref={header} className="ww-shell-header">
                  {phone ? (
                    <div className="ww-topbar">
                      {account}
                      {unpicked ? (
                        <div ref={setHeaderLead} className={styles.headerHost} />
                      ) : unlocked ? (
                        <TagSearchBar field placeholder={copy.searchNav} />
                      ) : (
                        <BrandLockup />
                      )}
                      <div className={styles.topbarActions}>
                        {receiveButton}
                        {unlocked && <NotificationsBell />}
                        {headerHost}
                      </div>
                    </div>
                  ) : (
                    <TopBar banner={noticeHost}>
                      {unlocked && <NotificationsBell />}
                      {receiveButton}
                      {account}
                      {headerHost}
                    </TopBar>
                  )}
                  {phone && noticeHost}
                </div>
              )}
              {pageHeader && noticeHost}
              <Outlet />
            </div>
          </main>
          {tabBar}
          {unlocked && <AnalyticsConsentPrompt />}
          {logoutPrompt && (
            <LogoutPrompt kind={logoutPrompt} onClose={() => setLogoutPrompt(null)} />
          )}
          {feedbackOpen && (
            <FeedbackModal
              analyticsConsent={analyticsConsent}
              onAnalyticsConsent={(granted) =>
                void saveSetting(session.database, "analyticsConsent", granted)
              }
              onClose={() => setFeedbackOpen(false)}
            />
          )}
          {scanShare.session && (
            <ScannerModal
              key={scanShare.session.id}
              onClose={() => scanShare.close(scanShare.session!.id)}
              onShare={() => {
                scanShare.close(scanShare.session!.id)
                openReceive()
              }}
              resolvePayload={(payload) => scanShare.resolve(scanShare.session!.id, payload)}
              onDestination={(destination) =>
                scanShare.destination(scanShare.session!.id, destination)
              }
            />
          )}
        </div>
      </HeaderSlot.Provider>
    </ShellActionsContext.Provider>
  )
}
