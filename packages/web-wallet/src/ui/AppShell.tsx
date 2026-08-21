import {
  AuroraBackground,
  GradientInitialAvatar,
  GradientText,
  Icon,
  TabBarShell,
  ZkMoneyRoot,
} from "@obsidion/web-ds"
import { Outlet, useLocation, useNavigate } from "react-router-dom"
import { loadWalletIdentity } from "../features/identity/walletIdentity"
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

const NAV_ITEMS = [
  { path: "/", label: "Home", icon: "home" },
  { path: "/activity", label: "Activity", icon: "history-clock" },
  { path: "/contacts", label: "Contacts", icon: "person" },
  { path: "/settings", label: "Settings", icon: "lock-shield" },
]

function activePath(pathname: string): string {
  if (pathname.startsWith("/activity")) return "/activity"
  if (pathname.startsWith("/contacts") || pathname.startsWith("/connect")) return "/contacts"
  if (pathname.startsWith("/settings")) return "/settings"
  return "/"
}

/**
 * Wallet layout: fixed sidebar (nav + account card) beside a scrolling content
 * column. Phone widths hide the sidebar and navigate via the bottom tab bar
 * instead (the swap is CSS-only — see shell.css breakpoints).
 */
export function SidebarLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const identity = loadWalletIdentity()
  const active = activePath(location.pathname)

  return (
    <div className="ww-shell">
      <nav className="ww-sidebar">
        <div className="ww-sidebar__brand">
          <Icon name="lock-shield" size={20} color="#A000FF" />
          <GradientText gradient="brand" size={18} weight={700}>
            zk.money
          </GradientText>
        </div>
        {NAV_ITEMS.map((item) => (
          <button
            key={item.path}
            type="button"
            className={[
              "zkm-btn-reset ww-nav-item",
              active === item.path ? "ww-nav-item--active" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => navigate(item.path)}
          >
            <Icon name={item.icon} size={18} />
            <span>{item.label}</span>
          </button>
        ))}
        <div style={{ flex: 1 }} />
        {identity && (
          <div className="ww-sidebar__account">
            <GradientInitialAvatar name={identity.handle} size={36} ringed />
            <div className="ww-sidebar__account-meta">
              <GradientText gradient="brand" size={13} weight={700}>
                @{identity.handle}
              </GradientText>
              <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                zk.money
              </span>
            </div>
          </div>
        )}
      </nav>
      <main className="ww-main">
        <div className="ww-content">
          <Outlet />
        </div>
      </main>
      <div className="ww-tabbar">
        <TabBarShell
          tabs={NAV_ITEMS.map((item) => ({
            name: item.path,
            label: item.label,
            icon: item.icon,
          }))}
          activeTab={active}
          onTabChange={(path) => navigate(path)}
        />
      </div>
    </div>
  )
}
