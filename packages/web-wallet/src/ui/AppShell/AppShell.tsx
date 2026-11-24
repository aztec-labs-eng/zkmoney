import {
  AccountPill,
  DropdownMenu,
  GradientInitialAvatar,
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
import { AnalyticsConsentPrompt } from "../../features/onboarding/AnalyticsConsentModal/AnalyticsConsentModal"
import { useRegistrationDepositOwed } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useActionGuard } from "@obsidion/wallet-features/flows/useActionGate"
import type { WalletAction } from "@obsidion/wallet-features/actionGate"
import { useTagUnpicked } from "@obsidion/wallet-features/flows/onboarding/useTagUnpicked"
import { TagSearchBar } from "../../features/contacts/TagSearchBar"
// eslint-disable-next-line local/ui-session -- ZKM-1668
import { enteredIdentity } from "../../session/account"
import { LogoutPrompt, type LogoutKind } from "../../features/identity/LogoutPrompt/LogoutPrompt"
import {
  isLogoutBlockedByRegistration,
  isTagPresentationPending,
  NO_SERVICE,
  serviceStatus,
  WalletError,
} from "@obsidion/front-core"
import { useTagPresentationPending } from "@obsidion/wallet-features/flows/registration/useRegistrationEscalated"
// eslint-disable-next-line local/ui-session -- ZKM-1668
import { useOpenSession, useSession } from "../../session/session"
import { getDesktopL1Bridge } from "../../platform/desktopBridge"
import { saveSetting } from "../../platform/storage/deviceKeys"
import { nextTheme, type Theme } from "../../platform/storage/theme"
import { ScannerModal } from "../../features/scan/ScannerModal"
import { scanPayload } from "@obsidion/wallet-features/flows/scan/scanPayload"
import { useScanNavigation } from "../../features/scan/ScanNavigation"
import { useScanShare } from "../../features/scan/useScanShare"
import { BrandLockup } from "../BrandLockup"
import { FeedbackModal } from "../FeedbackModals"
import { BootSplash } from "../PxeBoot"
import { MobileMenu } from "../MobileMenu"
import { usePhoneLayout } from "../usePhoneLayout"
import { useNotificationsPanelOpen } from "../NotificationsPanel/NotificationsPanel"
import { NotificationsBell } from "../NotificationsBell/NotificationsBell"
import { useStore } from "@obsidion/front-core/react"
import { useDemoMode } from "../../dev/demoFlag"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { useReceivedRequestCount } from "../../features/requests/receivedRequestCount"
import { NonContactRequestsBadge } from "../../features/requests/NonContactRequestsScreen"
import { BackupNudgeBadge } from "../../features/backupPasskey/BackupNudge/BackupNudge"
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
import { fmt } from "../../lib/fmt"
import { useDomEffect, useDomLayoutEffect } from "../useDomEffect"
import { activePath } from "./activePath"
import { NoticeSlot } from "./noticeSlot"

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
      {open ? <Outlet /> : <BootSplash />}
    </ShellRoot>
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

/** The theme control shows the theme it switches to. */
const THEME_ICONS: Record<Theme, IconName> = { dark: "moon", light: "sun" }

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
/** Phone tab bar (Figma 3263:2289). Payments is reached from Wallet and the drawer. */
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
type ShellActions = {
  openMenu: ShellAction
  openReceive: ShellAction
  openScanner: ShellAction
  scannerAvailable: boolean
}
const ShellActionsContext = createContext<ShellActions | null>(null)

/** Page headers use the same menu, Receive and Scan entry points as the shell. */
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
  const theme = useStore(session.page.theme.current)
  const identityView = useStore(session.identity)
  const identity = identityView.value
  const { passkeyMap } = useStore(session.device)
  const tagPending = useTagPresentationPending(session)
  const awaitingActivation = useRegistrationDepositOwed(session)
  const guard = useActionGuard(session, session.page.demo.active())
  // An unpicked drawn tag is never shown: no account button and no share.
  const unpicked = useTagUnpicked(session)
  const active = activePath(location.pathname)
  const [open, setOpen] = useState(false)
  const phone = usePhoneLayout()
  const requestCount = useReceivedRequestCount()
  const [notificationsOpen, setNotificationsOpen] = useNotificationsPanelOpen()
  const [logoutPrompt, setLogoutPrompt] = useState<LogoutKind | null>(null)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const analyticsConsent = useStore(session.device, (s) => s.analyticsConsent)
  const main = useRef<HTMLElement>(null)
  const header = useRef<HTMLDivElement>(null)
  const menuOpener = useRef<HTMLElement | null>(null)
  const handoff = useScanNavigation()
  // Same unlock condition as UnlockGate: the bell must not surface stored notifications
  // above the locked pane.
  const unlocked =
    useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready" || demoMode.active()
  const pageHeader =
    phone && unlocked && mobilePageHeaderPaths.some((path) => matchPath(path, location.pathname))
  const setNoticeSlot = useContext(NoticeSlot)
  const noticeHost = <div ref={setNoticeSlot} className={styles.noticeHost} />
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
  const captureOpener = (source?: HTMLElement) => {
    const focused =
      source ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    return focused?.closest("#wallet-menu") ? menuOpener.current : focused
  }

  const openMenu = useCallback<ShellAction>(
    (event) => {
      menuOpener.current =
        event?.currentTarget ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null)
      setNotificationsOpen(false)
      setOpen(true)
    },
    [setNotificationsOpen],
  )
  const openReceive = useCallback<ShellAction>(() => {
    setOpen(false)
    setNotificationsOpen(false)
    if (awaitingActivation) navigate("/deposit")
    // Locked, nothing can tell yet whether the upgrade comes first: the route asks once unlocked.
    else if (!unlocked) navigate("/receive")
    else guard("receive", () => navigate("/receive"))
  }, [awaitingActivation, navigate, setNotificationsOpen, guard, unlocked])
  const openScanShare = scanShare.open
  const openScanner = useCallback<ShellAction>(
    (event) => {
      if (!scannerAvailable) return
      const opener = captureOpener(event?.currentTarget)
      setOpen(false)
      setNotificationsOpen(false)
      openScanShare("scan", opener)
    },
    [scannerAvailable, setNotificationsOpen, openScanShare],
  )
  const shellActions = useMemo(
    () => ({ openMenu, openReceive, openScanner, scannerAvailable }),
    [openMenu, openReceive, openScanner, scannerAvailable],
  )

  // A new route, a layout change or the notifications panel closes the menus.
  const shellKey = `${location.key}:${phone}`
  const [menuKey, setMenuKey] = useState(shellKey)
  if (menuKey !== shellKey) {
    setMenuKey(shellKey)
    setOpen(false)
    setAccountMenuOpen(false)
  }
  if (open && notificationsOpen) setOpen(false)
  // The phone header's glass shows as much as the page has slid under it, so a page that scrolls a
  // few pixels past the screen never flashes it. The page starts one content gap below the pinned
  // header. While the notifications sheet is open, the header has no glass.
  useDomLayoutEffect(() => {
    const scroller = main.current
    const bar = header.current
    if (!phone || notificationsOpen || !scroller || !bar?.parentElement) return
    const start =
      parseFloat(getComputedStyle(bar.parentElement).rowGap) +
      parseFloat(getComputedStyle(bar).marginBottom)
    const update = () => {
      const under = scroller.scrollTop - start
      bar.style.setProperty("--ww-header-glass", `${Math.min(Math.max(under / GLASS_RAMP, 0), 1)}`)
    }
    update()
    scroller.addEventListener("scroll", update, { passive: true })
    return () => {
      scroller.removeEventListener("scroll", update)
      bar.style.removeProperty("--ww-header-glass")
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
    setOpen(false)
    setNotificationsOpen(false)
    setLogoutPrompt(unlocked && isLogoutBlockedByRegistration(session) ? "blocked" : "confirm")
  }

  /** False when the tab stays as it is, so the tab bar does not buzz. */
  const go = (path: string, { replace = false } = {}) => {
    setOpen(false)
    if (awaitingActivation && ACTIVATION_GATED.has(path)) {
      navigate("/deposit", { replace })
      return active !== activePath("/deposit")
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
  const accountPill = (onClick: () => void, ariaLabel: string) =>
    identity && (
      <AccountPill
        name={identity.handle ?? `${identity.address.slice(0, 8)}…`}
        domain={identity.handle ? copy.identity.domain : copy.identity.noName}
        avatar={<GradientInitialAvatar name={identity.handle ?? identity.address} size={32} />}
        ariaLabel={ariaLabel}
        onClick={onClick}
      />
    )

  // Phone menu head: Receive and the identity pill, the one-tap way home.
  const drawerAccount = phone && unlocked && identity && !unpicked && (
    <div className={styles.drawerAccount}>
      <TopNavIconButton
        variant="outline"
        icon="qr-code-line"
        ariaLabel={copy.receiveCode}
        onClick={openReceive}
      />
      {accountPill(() => go(NAV.portfolio.path), fmt(copy.home, { identity: identityLabel }))}
    </div>
  )

  // The phone keeps it in the menu's head, which leaves the top bar's search its width.
  const themeButton = (
    <TopNavIconButton
      variant="outline"
      icon={THEME_ICONS[nextTheme(theme)]}
      ariaLabel={copy.theme[nextTheme(theme)]}
      onClick={() => session.page.theme.set(nextTheme(theme))}
    />
  )

  const navigation = (
    <SideNav
      variant={phone ? "drawer" : "rail"}
      className={phone ? "ww-sidebar ww-sidebar--open" : "ww-sidebar"}
      ariaLabel={copy.primaryNav}
      brand={
        <div className={styles.sidebarHead}>
          {drawerAccount || <BrandLockup />}
          {phone && (
            <div className={styles.sidebarHeadActions}>
              {themeButton}
              <TopNavIconButton
                variant="outline"
                icon="x"
                ariaLabel={copy.closeMenu}
                onClick={() => setOpen(false)}
              />
            </div>
          )}
        </div>
      }
      search={!phone && <TagSearchBar field placeholder={copy.searchNav} />}
      bottom={
        <>
          {navItem(NAV.activity)}
          {navItem(NAV.contacts, { badge: <NonContactRequestsBadge /> })}
          {phone &&
            navItem(NAV.settings, { badge: <BackupNudgeBadge className={styles.navBadge} /> })}
          {phone && <SideNavItem icon="logout" label={copy.logOut} onClick={logOut} />}
        </>
      }
      footer={
        <SideNavFooterCard
          icon="hearts-fill"
          label={copy.nav.feedback}
          onClick={() => {
            setOpen(false)
            setFeedbackOpen(true)
          }}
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
        collapsible={false}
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

  // The account menu holds Settings and Log out: under the plain pill on a desktop, under the
  // account button at the start of a phone's top bar.
  const account = !unpicked && identity && (
    <DropdownMenu
      id="account-menu"
      ariaLabel={copy.accountMenu}
      open={accountMenuOpen}
      onClose={() => setAccountMenuOpen(false)}
      align={phone ? "start" : "end"}
      items={[
        { icon: "settings", label: copy.nav.settings, onSelect: () => go(NAV.settings.path) },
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
      <BackupNudgeBadge className={styles.accountBadge} />
    </DropdownMenu>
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
      <div
        className={[
          "ww-shell",
          phone && location.pathname === PORTFOLIO_PATH ? "ww-shell--home" : "",
          tabBar ? "ww-shell--tabbar" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <div className="ww-shell__glow" aria-hidden />
        {phone ? (
          <MobileMenu open={open} onClose={() => setOpen(false)}>
            {navigation}
          </MobileMenu>
        ) : (
          navigation
        )}
        <main ref={main} className="ww-main" tabIndex={-1}>
          <div className="ww-content">
            {!pageHeader && (
              <div ref={header} className="ww-shell-header">
                {phone ? (
                  <div className="ww-topbar">
                    {account}
                    {unlocked ? <TagSearchBar placeholder={copy.search} /> : <BrandLockup />}
                    <div className={styles.topbarActions}>
                      {unlocked && <NotificationsBell />}
                      <TopNavIconButton
                        variant="outline"
                        icon="menu"
                        ariaLabel={copy.openMenu}
                        hasPopup="dialog"
                        expanded={open}
                        controls={open ? "wallet-menu" : undefined}
                        onClick={() => openMenu()}
                      />
                    </div>
                  </div>
                ) : (
                  <TopBar banner={noticeHost}>
                    {unlocked && <NotificationsBell />}
                    {!unpicked && (
                      <TopNavIconButton
                        variant="outline"
                        icon="qr-code-line"
                        ariaLabel={copy.receiveCode}
                        onClick={() => openReceive()}
                      />
                    )}
                    {account}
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
        {logoutPrompt && <LogoutPrompt kind={logoutPrompt} onClose={() => setLogoutPrompt(null)} />}
        {feedbackOpen && (
          <FeedbackModal
            analyticsConsent={analyticsConsent}
            onAnalyticsConsent={(granted) =>
              void saveSetting(session.database, "analyticsConsent", granted)
            }
            onClose={() => setFeedbackOpen(false)}
          />
        )}
        {scanShare.session?.surface === "scan" && (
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
    </ShellActionsContext.Provider>
  )
}
