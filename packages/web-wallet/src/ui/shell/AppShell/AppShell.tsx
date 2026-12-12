import {
  GradientInitialAvatar,
  Icon,
  PrimaryGradientButton,
  TabBar,
  ZkMoneyRoot,
  type IconName,
  type TabConfig,
} from "@obsidion/web-ds"
import { useCallback, useRef, useState, type ReactNode } from "react"
import { Outlet, useLocation, useNavigate } from "react-router-dom"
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
import { nextTheme, type Theme } from "../../../platform/storage/theme"
import { ScannerModal } from "../../scan/ScannerModal/ScannerModal"
import { scanPayload } from "@obsidion/wallet-features/flows/scan/scanPayload"
import { useScanNavigation } from "../../scan/ScanNavigation"
import { useScanShare } from "../../scan/useScanShare"
import { BrandLockup } from "../../parts/BrandLockup"
import { BootSplash } from "../PxeBoot/PxeBoot"
import { BOOT_ERROR_LAYOUT } from "../BootErrorScreen"
import logoutCopy from "@obsidion/wallet-features/identity/logout.copy"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import { MobileMenu } from "../MobileMenu/MobileMenu"
import { PhoneIcon, type PhoneIconName } from "../../parts/PhoneIcon"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { useNotificationsPanelOpen } from "../NotificationsPanel/NotificationsPanel"
import { NotificationsBell } from "../NotificationsBell/NotificationsBell"
import { useStore } from "@obsidion/front-core/react"
import { selectDepositRoute } from "@obsidion/wallet-features/flows/registration/owedRegistration"
import { useOpenDeposit } from "../../deposit/useOpenDeposit"
import { useDemoMode } from "../../../dev/demoFlag"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { useSavingsAvailable } from "@obsidion/wallet-features/flows/savings/useSavings"
import { CARD_PATH, cardProgramOf } from "@obsidion/wallet-features/card/cardRoute"
import { createContext, useContext, useMemo } from "react"
import "../shell.css"
import styles from "./AppShell.module.css"
import copy from "./AppShell.copy"
import { fmt } from "../../../lib/fmt"
import { useDomLayoutEffect } from "../../parts/useDomEffect"
import { activePath } from "./activePath"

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

type NavItem = { label: string; icon: PhoneIconName; path: string }

/** The theme control shows the theme it switches to. */
const THEME_ICONS: Record<Theme, IconName> = { dark: "moon", light: "sun" }

const NAV_MAIN: NavItem[] = [
  { label: copy.nav.home, icon: "home", path: "/" },
  { label: copy.nav.savings, icon: "earn", path: "/savings" },
  { label: copy.nav.card, icon: "card", path: CARD_PATH },
  { label: copy.nav.deposit, icon: "coins", path: "/deposit" },
  { label: copy.nav.send, icon: "send", path: "/send" },
  { label: copy.nav.requests, icon: "payments-arrows", path: REQUESTS_PATH },
  { label: copy.nav.withdraw, icon: "tray-withdraw", path: "/withdraw" },
  { label: copy.nav.activity, icon: "history-clock", path: "/activity" },
]
const NAV_PHONE: NavItem[] = [
  { label: copy.nav.home, icon: "home", path: "/" },
  { label: copy.nav.savings, icon: "earn", path: "/savings" },
  { label: copy.nav.card, icon: "card", path: CARD_PATH },
  { label: copy.nav.deposit, icon: "coins", path: "/deposit" },
  { label: copy.nav.requests, icon: "payments-arrows", path: REQUESTS_PATH },
  { label: copy.nav.send, icon: "send", path: "/send" },
  { label: copy.nav.withdraw, icon: "tray-withdraw", path: "/withdraw" },
  { label: copy.nav.activity, icon: "history-clock", path: "/activity" },
]
const NAV_SETTINGS: NavItem = { label: copy.nav.settings, icon: "settings", path: "/settings" }
/** Phone tab bar: Home and the four payment actions, in the menu's order, each named by its path. */
const NAV_TABS: TabConfig[] = NAV_PHONE.filter(
  ({ path }) => path !== "/activity" && path !== "/savings" && path !== CARD_PATH,
).map(({ label, icon, path }) => ({ name: path, label, icon }))
/** Savings shows only once its deployment is known. The Card shows only where the profile names a Card System. */
const navItems = (items: NavItem[], savings: boolean, card: boolean) =>
  items.filter((item) => (item.path !== "/savings" || savings) && (item.path !== CARD_PATH || card))
/** How far the page slides under the phone header before its glass is whole. */
const GLASS_RAMP = 24
/** Routes that move money: with a name still waiting for its deposit they lead to Deposit. */
const ACTIVATION_GATED: ReadonlySet<string> = new Set([
  "/deposit",
  "/send",
  REQUESTS_PATH,
  "/withdraw",
])
/**
 * Nav items that start an action. A press on one never waits in the upgrade sheet: its route, or each
 * way out of the Send picker, waits for the check.
 */
const NAV_ACTIONS: Record<string, WalletAction> = {
  "/deposit": "deposit",
  "/send": "send",
  [REQUESTS_PATH]: "requests",
  "/withdraw": "withdraw",
}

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
  const [open, setOpen] = useState(false)
  const phone = usePhoneLayout()
  const [notificationsOpen, setNotificationsOpen] = useNotificationsPanelOpen()
  const [logoutPrompt, setLogoutPrompt] = useState<LogoutKind | null>(null)
  const main = useRef<HTMLElement>(null)
  const header = useRef<HTMLDivElement>(null)
  const menuOpener = useRef<HTMLElement | null>(null)
  const handoff = useScanNavigation()
  // Same unlock condition as UnlockGate: the bell must not surface stored notifications
  // above the locked pane.
  const unlocked =
    useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready" || demoMode.active()
  const savings = useSavingsAvailable(session)
  const card = cardProgramOf(session) !== undefined
  const pageHeader = phone && unlocked && mobilePageHeaderPaths.includes(location.pathname)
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
    if (awaitingActivation) openDeposit()
    // Locked, nothing can tell yet whether the upgrade comes first: the route asks once unlocked.
    else if (!unlocked) navigate("/receive")
    else guard("receive", () => navigate("/receive"))
  }, [awaitingActivation, openDeposit, navigate, setNotificationsOpen, guard, unlocked])
  const openScanShare = scanShare.open
  const openScanner = useCallback<ShellAction>(
    (event) => {
      if (!scannerAvailable) return
      const opener = captureOpener(event?.currentTarget)
      setOpen(false)
      setNotificationsOpen(false)
      openScanShare(opener)
    },
    [scannerAvailable, setNotificationsOpen, openScanShare],
  )
  const shellActions = useMemo(
    () => ({ openMenu, openReceive, openScanner, scannerAvailable }),
    [openMenu, openReceive, openScanner, scannerAvailable],
  )

  // A new route, a layout change or the notifications panel closes the menu.
  const shellKey = `${location.key}:${phone}`
  const [menuKey, setMenuKey] = useState(shellKey)
  if (menuKey !== shellKey) {
    setMenuKey(shellKey)
    setOpen(false)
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

  /** False when the tab stays as it is, so the tab bar does not buzz. */
  const go = (path: string, { replace = false } = {}) => {
    setOpen(false)
    if (awaitingActivation && ACTIVATION_GATED.has(path)) {
      openDeposit({ replace })
      return active !== depositRoute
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

  const navButton = (item: NavItem) => (
    <button
      key={item.label}
      type="button"
      className={["zkm-btn-reset ww-nav-item", active === item.path ? "ww-nav-item--active" : ""]
        .filter(Boolean)
        .join(" ")}
      aria-current={active === item.path ? "page" : undefined}
      onClick={() => go(item.path)}
    >
      {phone ? <PhoneIcon name={item.icon} /> : <Icon name={item.icon} size={24} />}
      <span>{item.label}</span>
    </button>
  )

  const identityLabel = identity
    ? identity.handle
      ? fmt(copy.identity.tag, { handle: identity.handle })
      : fmt(copy.identity.unnamed, { address: identity.address.slice(0, 8) })
    : ""
  const identityMeta = identity && (
    <span className={styles.accountMeta}>
      {identity.handle ? (
        <>
          <span>@{identity.handle}</span>
          <span>{copy.identity.domain}</span>
        </>
      ) : (
        <>
          <span>{`${identity.address.slice(0, 8)}…`}</span>
          <span>{copy.identity.noName}</span>
        </>
      )}
    </span>
  )

  // Phone menu head: the identity pill carries Receive and the one-tap way home.
  const drawerAccount = phone && unlocked && identity && !unpicked && (
    <div className={styles.sidebarAccount}>
      <button
        type="button"
        className={`zkm-btn-reset zkm-pressable ww-iconbtn zkm-on-brand ${styles.iconbtnBrand}`}
        aria-label={copy.receiveCode}
        onClick={openReceive}
      >
        <PhoneIcon name="qr-code" color="#fff" />
      </button>
      <button
        type="button"
        className={`zkm-btn-reset ${styles.sidebarIdentity}`}
        aria-label={fmt(copy.home, { identity: identityLabel })}
        onClick={() => go(NAV_PHONE[0].path)}
      >
        {identityMeta}
      </button>
    </div>
  )

  // The phone keeps it in the menu's head, which leaves the top bar's search its width.
  const themeButton = (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-iconbtn ww-iconbtn--lg"
      aria-label={copy.theme[nextTheme(theme)]}
      onClick={() => session.page.theme.set(nextTheme(theme))}
    >
      <Icon name={THEME_ICONS[nextTheme(theme)]} size={22} />
    </button>
  )

  const navigation = (
    <nav
      className={phone ? "ww-sidebar ww-sidebar--open" : "ww-sidebar"}
      aria-label={copy.primaryNav}
    >
      <div className={styles.sidebarHead}>
        {drawerAccount || <BrandLockup />}
        <div className={styles.sidebarHeadActions}>
          {phone && themeButton}
          {!drawerAccount && !unpicked && (
            <button
              type="button"
              className={`zkm-btn-reset zkm-pressable ww-iconbtn zkm-on-brand ${styles.iconbtnBrand}`}
              aria-label={copy.receiveCode}
              onClick={openReceive}
            >
              {phone ? (
                <PhoneIcon name="qr-code" color="#fff" />
              ) : (
                <Icon name="qr-code" size={24} color="#fff" />
              )}
            </button>
          )}
          <button
            type="button"
            className={
              phone
                ? "zkm-btn-reset zkm-pressable ww-iconbtn ww-iconbtn--lg"
                : "zkm-btn-reset zkm-pressable ww-iconbtn"
            }
            aria-label={copy.closeMenu}
            data-autofocus
            onClick={() => setOpen(false)}
          >
            {phone ? (
              <PhoneIcon name="x" size={32} color="var(--ink)" />
            ) : (
              <Icon name="x" size={24} />
            )}
          </button>
        </div>
      </div>
      <hr className="ww-divider" />
      <div className="ww-sidebar__menu">
        {navItems(phone ? NAV_PHONE : NAV_MAIN, savings, card).map(navButton)}
        <hr className="ww-divider" />
        {navButton(NAV_SETTINGS)}
      </div>
      <button
        type="button"
        className="zkm-btn-reset ww-nav-item"
        onClick={() => {
          setOpen(false)
          setNotificationsOpen(false)
          setLogoutPrompt(
            unlocked && isLogoutBlockedByRegistration(session) ? "blocked" : "confirm",
          )
        }}
      >
        {phone ? <PhoneIcon name="logout" /> : <Icon name="logout" size={24} />}
        <span>{copy.logOut}</span>
      </button>
    </nav>
  )

  const account = !unpicked && identity && !phone && (
    <button
      type="button"
      className={`zkm-btn-reset ${styles.account}`}
      aria-label={fmt(copy.accountSettings, { identity: identityLabel })}
      onClick={() => navigate("/settings")}
    >
      <GradientInitialAvatar name={identity.handle ?? identity.address} size={40} ringed />
      {identityMeta}
    </button>
  )

  const tabBar = phone && unlocked && !pageHeader && (
    <nav className="ww-tabbar" aria-label={copy.quickNav}>
      <TabBar tabs={NAV_TABS} activeTab={active} onTabChange={go} gap={4} />
    </nav>
  )

  return (
    <ShellActionsContext.Provider value={shellActions}>
      <div
        className={[
          "ww-shell",
          phone && location.pathname === "/" ? "ww-shell--home" : "",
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
        <main ref={main} className="ww-main">
          <div className="ww-content">
            {!pageHeader && (
              <div ref={header} className="ww-shell-header">
                <div className="ww-topbar">
                  {(!phone || unlocked) && (
                    <TagSearchBar placeholder={phone ? copy.search : undefined} />
                  )}
                  {phone && !unlocked && <BrandLockup />}
                  <div className={styles.topbarActions}>
                    {!phone && themeButton}
                    {unlocked && <NotificationsBell />}
                    {!phone && !unpicked && (
                      <button
                        type="button"
                        className="zkm-btn-reset zkm-pressable ww-iconbtn ww-iconbtn--lg"
                        aria-label={copy.receiveCode}
                        onClick={openReceive}
                      >
                        <Icon name="qr-code" size={24} />
                      </button>
                    )}
                    {!phone && account}
                    {phone && (
                      <button
                        type="button"
                        className={`zkm-btn-reset zkm-pressable ww-iconbtn ww-iconbtn--lg ${styles.iconbtnMenu}`}
                        aria-label={copy.openMenu}
                        aria-haspopup="dialog"
                        aria-expanded={open}
                        aria-controls={open ? "wallet-menu" : undefined}
                        onClick={openMenu}
                      >
                        <PhoneIcon name="menu" size={30} color="var(--ink)" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
            <Outlet />
          </div>
        </main>
        {tabBar}
        {unlocked && <AnalyticsConsentPrompt />}
        {logoutPrompt && <LogoutPrompt kind={logoutPrompt} onClose={() => setLogoutPrompt(null)} />}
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
    </ShellActionsContext.Provider>
  )
}
