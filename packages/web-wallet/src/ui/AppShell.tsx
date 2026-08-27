import {
  AuroraBackground,
  GradientInitialAvatar,
  GradientText,
  Icon,
  Toast,
  ZkMoneyRoot,
} from "@obsidion/web-ds"
import { useCallback, useEffect, useRef, useState } from "react"
import { Outlet, useLocation, useNavigate } from "react-router-dom"
import { ShareTagModal } from "../features/contacts/ShareTagModal"
import { TagSearchBar } from "../features/contacts/TagSearchBar"
import { loadWalletIdentity } from "../features/identity/walletIdentity"
import { logout } from "../features/identity/logout"
import appIconGlow from "../assets/home/app-icon-glow.svg"
import glow from "../assets/home/glow.svg"
import { LogoutModal } from "./LogoutModal"
import {
  NotificationsPanel,
  freshToasts,
  notificationRoute,
  toastKey,
  useNotificationsPanelOpen,
} from "./NotificationsPanel"
import {
  useAccountContext,
  useAppNotifications,
  type AppNotificationEntry,
} from "@obsidion/front-core"
import { webStorage } from "../platform/storage/WebStorageAdapter"
import { isDemoMode } from "../dev/demoFlag"
import "./shell.css"

/** Root frame: dark canvas at full viewport width. Layout comes from the nested layouts below. */
export function AppShell() {
  return (
    <ZkMoneyRoot flush style={{ minHeight: "100dvh" }}>
      <Outlet />
    </ZkMoneyRoot>
  )
}

/**
 * Public landing: brand panel (aurora, wordmark) beside a centered sheet card
 * hosting the content — `/link#…` and the 404. The panel hides under 960px; the
 * pane keeps its own aurora so the card never sits on a flat black canvas.
 */
export function OnboardingLayout() {
  return (
    <div className="ww-onboard">
      <div className="ww-onboard__brand">
        <AuroraBackground style={{ position: "absolute", inset: 0 }} />
        <div className="ww-onboard__brand-row">
          <Icon name="lock-shield" size={20} color="#A000FF" />
          <GradientText gradient="brand" size={18} weight={700}>
            zk.money
          </GradientText>
        </div>
      </div>
      <div className="ww-onboard__pane">
        <AuroraBackground style={{ position: "absolute", inset: 0 }} />
        <div className="ww-onboard-card">
          <Outlet />
        </div>
      </div>
    </div>
  )
}

/** App-store tile + wordmark. */
export function BrandLockup() {
  return (
    <div className="ww-brand">
      <span className="ww-brand__tile" aria-hidden>
        <img src={appIconGlow} alt="" />
        <span>zk.</span>
        <span>money</span>
      </span>
      <span className="ww-brand__name">zk.money</span>
    </div>
  )
}

type NavItem = { label: string; icon: string; path: string }

const NAV_MAIN: NavItem[] = [
  { label: "Home", icon: "home", path: "/" },
  { label: "Contacts", icon: "person", path: "/contacts" },
  { label: "Deposit", icon: "coins", path: "/deposit" },
  { label: "Send", icon: "send", path: "/send" },
  { label: "Receive", icon: "arrow-down", path: "/receive" },
  { label: "Withdraw", icon: "tray-withdraw", path: "/withdraw" },
  { label: "Activity", icon: "history-clock", path: "/activity" },
  { label: "Groups & Links", icon: "link", path: "/pots" },
]
const NAV_SETTINGS: NavItem = { label: "Settings", icon: "settings", path: "/settings" }

function activePath(pathname: string): string {
  if (pathname.startsWith("/contacts") || pathname.startsWith("/connect")) return "/contacts"
  for (const p of [
    "/activity",
    "/settings",
    "/deposit",
    "/receive",
    "/withdraw",
    "/send",
    "/pots",
  ]) {
    if (pathname.startsWith(p)) return p
  }
  return "/"
}

/**
 * Wallet layout: fixed sidebar menu beside a scrolling content column over the
 * brand glow. Phones hide the sidebar behind a hamburger; it slides in as a
 * full-height drawer (CSS-only swap — see shell.css breakpoints).
 */
export function SidebarLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const identity = loadWalletIdentity()
  const active = activePath(location.pathname)
  const [open, setOpen] = useState(false)
  const [logoutPrompt, setLogoutPrompt] = useState(false)
  const [shareTag, setShareTag] = useState(false)
  // Same unlock condition as UnlockGate: the bell must not surface stored notifications
  // above the locked pane.
  const unlocked = !!useAccountContext().obsidionAccount || isDemoMode()

  useEffect(() => setOpen(false), [location.pathname])

  const go = (item: NavItem) => {
    setOpen(false)
    navigate(item.path)
  }

  const navButton = (item: NavItem) => (
    <button
      key={item.label}
      type="button"
      className={["zkm-btn-reset ww-nav-item", active === item.path ? "ww-nav-item--active" : ""]
        .filter(Boolean)
        .join(" ")}
      onClick={() => go(item)}
    >
      <Icon name={item.icon} size={24} />
      <span>{item.label}</span>
    </button>
  )

  return (
    <div className="ww-shell">
      <img className="ww-shell__glow" src={glow} alt="" aria-hidden />
      <header className="ww-mobilebar">
        <BrandLockup />
        <button
          type="button"
          className="zkm-btn-reset ww-iconbtn"
          aria-label="Open menu"
          onClick={() => setOpen(true)}
        >
          <Icon name="menu" size={24} />
        </button>
      </header>
      {open && <div className="ww-drawer-scrim" onClick={() => setOpen(false)} />}
      <nav className={["ww-sidebar", open ? "ww-sidebar--open" : ""].filter(Boolean).join(" ")}>
        <div className="ww-sidebar__head">
          <BrandLockup />
          <div className="ww-sidebar__head-actions">
            <button
              type="button"
              className="zkm-btn-reset ww-iconbtn ww-iconbtn--brand"
              aria-label="Share @tag"
              onClick={() => setShareTag(true)}
            >
              <Icon name="qr-code" size={24} color="#fff" />
            </button>
            <button
              type="button"
              className="zkm-btn-reset ww-iconbtn"
              aria-label="Close menu"
              onClick={() => setOpen(false)}
            >
              <Icon name="x" size={24} />
            </button>
          </div>
        </div>
        <hr className="ww-divider" />
        <div className="ww-sidebar__menu">
          {NAV_MAIN.map(navButton)}
          <hr className="ww-divider" />
          {navButton(NAV_SETTINGS)}
        </div>
        <button
          type="button"
          className="zkm-btn-reset ww-nav-item"
          onClick={() => setLogoutPrompt(true)}
        >
          <Icon name="logout" size={24} />
          <span>Logout</span>
        </button>
      </nav>
      <main className="ww-main">
        <div className="ww-content">
          <div className="ww-topbar">
            <TagSearchBar />
            <div className="ww-topbar__actions">
              {unlocked && <NotificationsBell />}
              <button
                type="button"
                className="zkm-btn-reset ww-iconbtn ww-iconbtn--lg"
                aria-label="Share @tag"
                onClick={() => setShareTag(true)}
              >
                <Icon name="qr-code" size={24} />
              </button>
              {identity && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-account"
                  onClick={() => navigate("/settings")}
                >
                  <GradientInitialAvatar name={identity.handle ?? identity.address} size={40} ringed />
                  <span className="ww-account__meta">
                    {identity.handle ? (
                      <>
                        <span>@{identity.handle}</span>
                        <span>.zk.money</span>
                      </>
                    ) : (
                      <>
                        <span>{`${identity.address.slice(0, 8)}…`}</span>
                        <span>no name yet</span>
                      </>
                    )}
                  </span>
                </button>
              )}
            </div>
          </div>
          <Outlet />
        </div>
      </main>
      {logoutPrompt && <LogoutModal onClose={() => setLogoutPrompt(false)} onConfirm={logout} />}
      {shareTag && <ShareTagModal onClose={() => setShareTag(false)} />}
    </div>
  )
}

/** Bell + dropdown. Closing by any route marks everything read (mobile parity). */
function NotificationsBell() {
  const navigate = useNavigate()
  const [open, setOpen] = useNotificationsPanelOpen()
  const anchorRef = useRef<HTMLDivElement>(null)
  const { entries, hydrated, unreadCount, dismiss, markAllRead } = useAppNotifications(webStorage)
  const close = useCallback(() => {
    setOpen(false)
    void markAllRead()
  }, [markAllRead])

  // Entries minted after hydration pop a toast, one at a time; the stored backlog stays behind the
  // bell. An id leaves the queue once its toast has shown.
  const seen = useRef<Set<string> | null>(null)
  const [queue, setQueue] = useState<AppNotificationEntry[]>([])
  const toast = queue[0] ?? null
  useEffect(() => {
    if (!hydrated) return
    if (!seen.current) {
      seen.current = new Set(entries.map(toastKey))
      return
    }
    const fresh = freshToasts(entries, seen.current)
    fresh.forEach((e) => seen.current!.add(toastKey(e)))
    if (fresh.length) setQueue((q) => [...q, ...fresh])
  }, [entries, hydrated])
  const dropToast = useCallback(() => setQueue((q) => q.slice(1)), [])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(dropToast, 8000)
    return () => clearTimeout(t)
  }, [toast, dropToast])
  // Opening the panel shows the same entries; a toast for a dismissed entry has nothing to open.
  useEffect(() => {
    if (open) setQueue([])
  }, [open])
  useEffect(() => {
    if (toast && !entries.some((e) => e.id === toast.id)) dropToast()
  }, [entries, toast, dropToast])
  const openToast = () => {
    if (!toast) return
    void dismiss(toast.id)
    dropToast()
    const route = notificationRoute(toast)
    if (route) navigate(route.to, route.state ? { state: route.state } : undefined)
  }

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!anchorRef.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close()
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open, close])

  return (
    <div className="ww-notifications__anchor" ref={anchorRef}>
      <button
        type="button"
        className="zkm-btn-reset ww-iconbtn ww-iconbtn--lg"
        aria-label="Notifications"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Icon name="bell" size={24} />
        {unreadCount > 0 && <span className="ww-notifications__bell-dot" />}
      </button>
      {open && <NotificationsPanel onClose={close} />}
      {toast && !open && (
        <Toast
          className="ww-notifications__toast"
          kind={toast.severity === "error" ? "error" : "success"}
          message={`${toast.title} — ${toast.description}`}
          actionLabel={notificationRoute(toast) ? "Open" : undefined}
          onAction={openToast}
          onDismiss={dropToast}
        />
      )}
    </div>
  )
}
