import {
  AuroraBackground,
  GradientInitialAvatar,
  GradientText,
  Icon,
  ZkMoneyRoot,
} from "@obsidion/web-ds"
import { useEffect, useRef, useState } from "react"
import { Outlet, useLocation, useNavigate } from "react-router-dom"
import { TagSearchBar } from "../features/contacts/TagSearchBar"
import { loadWalletIdentity } from "../features/identity/walletIdentity"
import { logout } from "../features/identity/logout"
import appIconGlow from "../assets/home/app-icon-glow.svg"
import glow from "../assets/home/glow.svg"
import { LogoutModal } from "./LogoutModal"
import { NotificationsPanel } from "./NotificationsPanel"
import { useAppNotifications } from "@obsidion/front-core"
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
  { label: "Deposit", icon: "coins", path: "/receive" },
  { label: "Send", icon: "send", path: "/send" },
  { label: "Receive", icon: "arrow-down", path: "/contacts/my-code" },
  { label: "Withdraw", icon: "tray-withdraw", path: "/withdraw" },
  { label: "Activity", icon: "history-clock", path: "/activity" },
]
const NAV_SETTINGS: NavItem = { label: "Settings", icon: "settings", path: "/settings" }

function activePath(pathname: string): string {
  if (pathname.startsWith("/contacts/my-code")) return "/contacts/my-code"
  if (pathname.startsWith("/contacts") || pathname.startsWith("/connect")) return "/contacts"
  for (const p of ["/activity", "/settings", "/receive", "/withdraw", "/send", "/links"]) {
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
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const notificationsRef = useRef<HTMLDivElement>(null)
  const { unreadCount, markAllRead } = useAppNotifications()

  // Outside click / Escape closes the panel; closing marks everything read (mobile parity).
  useEffect(() => {
    if (!notificationsOpen) return
    const close = () => {
      setNotificationsOpen(false)
      void markAllRead()
    }
    const onDown = (e: MouseEvent) => {
      if (!notificationsRef.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close()
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [notificationsOpen, markAllRead])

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
              aria-label="My code"
              onClick={() => navigate("/contacts/my-code")}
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
              <div className="ww-notifications__anchor" ref={notificationsRef}>
                <button
                  type="button"
                  className="zkm-btn-reset ww-iconbtn ww-iconbtn--lg"
                  aria-label="Notifications"
                  aria-expanded={notificationsOpen}
                  onClick={() => {
                    if (notificationsOpen) void markAllRead()
                    setNotificationsOpen(!notificationsOpen)
                  }}
                >
                  <Icon name="bell" size={24} />
                  {unreadCount > 0 && <span className="ww-notifications__bell-dot" />}
                </button>
                {notificationsOpen && (
                  <NotificationsPanel
                    onClose={() => {
                      setNotificationsOpen(false)
                      void markAllRead()
                    }}
                  />
                )}
              </div>
              <button
                type="button"
                className="zkm-btn-reset ww-iconbtn ww-iconbtn--lg"
                aria-label="My code"
                onClick={() => navigate("/contacts/my-code")}
              >
                <Icon name="qr-code" size={24} />
              </button>
              {identity && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-account"
                  onClick={() => navigate("/settings")}
                >
                  <GradientInitialAvatar name={identity.handle} size={40} ringed />
                  <span className="ww-account__meta">
                    <span>@{identity.handle}</span>
                    <span>.zk.money</span>
                  </span>
                </button>
              )}
            </div>
          </div>
          <Outlet />
        </div>
      </main>
      {logoutPrompt && <LogoutModal onClose={() => setLogoutPrompt(false)} onConfirm={logout} />}
    </div>
  )
}
