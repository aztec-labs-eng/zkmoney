import {
  AuroraBackground,
  GradientInitialAvatar,
  GradientText,
  Icon,
  IconCircle,
  TabBarShell,
  ZkMoneyRoot,
} from "@obsidion/web-ds"
import { Outlet, useLocation, useNavigate } from "react-router-dom"
import { loadWalletIdentity } from "../features/identity/walletIdentity"
import { HeaderSearch } from "../features/search/HeaderSearch"
import "./shell.css"

/** Root frame: dark canvas at full viewport width. Layout comes from the nested layouts below. */
export function AppShell() {
  return (
    <ZkMoneyRoot flush style={{ minHeight: "100dvh" }}>
      <Outlet />
    </ZkMoneyRoot>
  )
}

const BRAND_FEATURES = [
  {
    icon: "lock-shield",
    title: "Private by default",
    body: "Balances and payments are encrypted — nothing hits the public chain.",
  },
  {
    icon: "fingerprint",
    title: "Secured by your passkey",
    body: "No seed phrases and nothing stored on a server. Only you can enter.",
  },
  {
    icon: "gift",
    title: "Free to start",
    body: "Your first transactions are sponsored with your claimed @tag.",
  },
]

/**
 * Onboarding / public landing: brand panel (aurora, wordmark, feature rows)
 * beside a centered sheet card hosting the step content — claim, enter, and
 * `/link#…`. The panel hides under 960px; the pane keeps its own aurora so the
 * card never sits on a flat black canvas.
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
        <div className="ww-onboard__brand-inner">
          <GradientText gradient="title" size={40} weight={700} style={{ lineHeight: 1.15 }}>
            Your money, private by default.
          </GradientText>
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-24)" }}>
            {BRAND_FEATURES.map((f) => (
              <div key={f.icon} className="ww-onboard__feature">
                <IconCircle name={f.icon} />
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span
                    className="zkm-type-card-title"
                    style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
                  >
                    {f.title}
                  </span>
                  <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
                    {f.body}
                  </span>
                </div>
              </div>
            ))}
          </div>
          <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
            Built on Aztec — zero-knowledge proofs, on your device.
          </span>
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
        <header className="ww-header">
          <HeaderSearch />
        </header>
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
