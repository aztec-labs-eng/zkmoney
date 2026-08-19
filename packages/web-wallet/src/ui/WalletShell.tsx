import { useState, type ReactNode } from "react"
import {
  DestructiveActionButton,
  GradientInitialAvatar,
  GradientText,
  Icon,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { Outlet, useLocation, useNavigate } from "react-router-dom"
import { useBalance } from "@obsidion/front-core"
import { clearWalletIdentity, loadWalletIdentity } from "../features/identity/walletIdentity"
import { LostRegistrationNoticeCard } from "../features/onboarding/LostRegistrationNoticeCard"
import {
  useRegistrationEscalated,
  useTagPresentationPending,
} from "../features/onboarding/webRegistration"
import { useSipaDeposits } from "../features/deposit/useSipaDeposits"
import { useIsMobile } from "./hooks"
import { useHideBalances } from "./prefs"
import { PickRecipientModal } from "./PickRecipientModal"
import { RightRail } from "./RightRail"
import { ScanScreen } from "./ScanScreen"
import { ShareTagModal } from "./ShareTagModal"
import { WalletCard, type WalletAction } from "./WalletCard"
import { useActivityEntries } from "./screens/useActivityEntries"

type NavKey =
  | "home"
  | "contacts"
  | "deposit"
  | "send"
  | "receive"
  | "withdraw"
  | "activity"
  | "settings"
  | "logout"

const NAV_MAIN: { key: NavKey; label: string; icon: string }[] = [
  { key: "home", label: "Home", icon: "home" },
  { key: "contacts", label: "Contacts", icon: "person" },
  { key: "deposit", label: "Deposit", icon: "tray-deposit" },
  { key: "send", label: "Send", icon: "send" },
  { key: "receive", label: "Receive", icon: "receive" },
  { key: "withdraw", label: "Withdraw", icon: "tray-withdraw" },
  { key: "activity", label: "Activity", icon: "history-clock" },
]

function activeNavKey(pathname: string): NavKey {
  if (pathname.startsWith("/contacts") || pathname.startsWith("/connect")) return "contacts"
  if (pathname.startsWith("/deposit")) return "deposit"
  if (pathname.startsWith("/links")) return "send"
  if (pathname.startsWith("/requests")) return "receive"
  if (pathname.startsWith("/withdraw")) return "withdraw"
  if (pathname.startsWith("/activity")) return "activity"
  if (pathname.startsWith("/settings")) return "settings"
  return "home"
}

/**
 * The app shell every wallet screen lives in: left nav + top bar + wallet card + right rail on
 * desktop; account top bar + drawer nav + wallet card on mobile (the rail deliberately does not
 * render there). Routed screens open as modals over this layout — the shell stays mounted and
 * visible behind them.
 */
export function WalletShellLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const isMobile = useIsMobile()
  const identity = loadWalletIdentity()
  const handle = identity?.handle ?? ""

  const { walletBalance, balanceKnown } = useBalance()
  const [hideBal, setHideBal] = useHideBalances()
  const { entries, hydrated, detailModals } = useActivityEntries()
  // SIPA deposit sync loop runs for the whole wallet surface — the shell is always mounted here.
  useSipaDeposits()
  const claiming = useTagPresentationPending()
  const escalated = useRegistrationEscalated()

  const [picker, setPicker] = useState<"send" | "request" | null>(null)
  const [share, setShare] = useState(false)
  const [scan, setScan] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [confirmingLogout, setConfirmingLogout] = useState(false)

  const isHome = location.pathname === "/"
  const active = activeNavKey(location.pathname)
  const populated = Number.parseFloat(walletBalance) > 0 || entries.length > 0

  const onNav = (key: NavKey) => {
    setDrawer(false)
    switch (key) {
      case "home":
        return navigate("/")
      case "contacts":
        return navigate("/contacts")
      case "deposit":
        return navigate("/deposit")
      case "send":
        return setPicker("send")
      case "receive":
        return setPicker("request")
      case "withdraw":
        return navigate("/withdraw")
      case "activity":
        return navigate("/activity")
      case "settings":
        return navigate("/settings")
      case "logout":
        return setConfirmingLogout(true)
    }
  }

  const onAction = (action: WalletAction) => {
    if (action === "deposit") navigate("/deposit")
    else if (action === "withdraw") navigate("/withdraw")
    else setPicker(action === "send" ? "send" : "request")
  }

  const logout = () => {
    // Local sign-out only: the passkey (and the on-chain claim) survive, so
    // /enter recovers this account on the next visit.
    clearWalletIdentity()
    navigate("/claim")
  }

  const navItem = (item: { key: NavKey; label: string; icon: string }) => (
    <button
      key={item.key}
      type="button"
      className={[
        "zkm-btn-reset wws-nav-item",
        active === item.key && item.key !== "logout" ? "wws-nav-item--active" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={() => onNav(item.key)}
    >
      <Icon name={item.icon} size={18} />
      <span>{item.label}</span>
    </button>
  )

  const navItems = (
    <>
      {NAV_MAIN.map(navItem)}
      <div className="wws-nav-divider" />
      {navItem({ key: "settings", label: "Settings", icon: "lock-shield" })}
      <div className="wws-nav-divider" />
      {navItem({ key: "logout", label: "Logout", icon: "arrow-right" })}
    </>
  )

  const brand = (
    <div className="wws-brand">
      <Icon name="lock-shield" size={20} color="#A000FF" />
      <GradientText gradient="brand" size={18} weight={700}>
        zk.money
      </GradientText>
    </div>
  )

  // Rendered in both headers (desktop + mobile) — distinct testids keep locators unambiguous.
  const accountBlock = (testid: string) => (
    <div className="wws-account" data-testid={testid}>
      <GradientInitialAvatar name={handle || "?"} size={34} ringed />
      <div className="wws-account__meta">
        <GradientText gradient="brand" size={13} weight={700}>
          @{handle}
        </GradientText>
        <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
          .zk.money
        </span>
      </div>
    </div>
  )

  const qrButton = (testid: string) => (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable wws-qrbtn"
      aria-label="Share your @tag"
      data-testid={testid}
      onClick={() => {
        setDrawer(false)
        setShare(true)
      }}
    >
      <Icon name="qr-code" size={18} color="#fff" />
    </button>
  )

  // Unread state is owned by the Notifications issue; until it wires a real count the dot stays off.
  const unreadCount = 0
  const bellButton = (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable wws-iconbtn"
      aria-label="Notifications"
      data-testid="topbar-bell"
    >
      <Icon name="bell" size={18} color="#fff" />
      {unreadCount > 0 && <span className="wws-dot" aria-hidden />}
    </button>
  )

  return (
    <div className="wws">
      <nav className="wws-nav" data-testid="left-nav">
        {brand}
        <div className="wws-nav-divider" />
        {navItems}
      </nav>

      <div className="wws-body">
        <header className="wws-topbar wws-desktop-only">
          <div className="wws-search" data-testid="topbar-search">
            <Icon name="search" size={16} color="var(--text-secondary)" />
            {/* Appearance only — search behaviour ships with the Search issue. */}
            <input placeholder="Search @tag" aria-label="Search @tag" />
            <span className="wws-search__suffix">.zk.money</span>
          </div>
          <div className="wws-topbar__right">
            {bellButton}
            {qrButton("topbar-qr")}
            {accountBlock("topbar-account")}
          </div>
        </header>

        <header className="wws-topbar wws-topbar--mobile wws-mobile-only">
          {accountBlock("topbar-account-mobile")}
          <div className="wws-topbar__right">
            {/* State-dependent action icon per the mobile frames: tag QR while empty, bell once populated. */}
            {populated ? bellButton : qrButton("topbar-qr-mobile")}
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable wws-iconbtn"
              aria-label="Menu"
              data-testid="topbar-menu"
              onClick={() => setDrawer(true)}
            >
              <MenuGlyph />
            </button>
          </div>
        </header>

        <div className="wws-content">
          <main className="wws-main">
            <LostRegistrationNoticeCard />
            {claiming && identity && (
              // The only place web offers the manual completion path — unreachable otherwise,
              // and an escalated claim has no background driver left behind it.
              <button
                type="button"
                className="zkm-btn-reset zkm-type-body-sm wws-claiming"
                onClick={() => navigate(`/claim/${identity.handle}`)}
              >
                {escalated ? `@${handle} — still claiming, check status` : `@${handle} — claiming…`}
              </button>
            )}
            <WalletCard
              entries={entries}
              hydrated={hydrated}
              walletBalance={walletBalance}
              balanceKnown={balanceKnown}
              hideBalance={hideBal}
              onToggleHideBalance={() => setHideBal(!hideBal)}
              onAction={onAction}
            />
          </main>
          <aside className="wws-rail" data-testid="right-rail">
            <RightRail handle={handle} onShareTag={() => setShare(true)} />
          </aside>
        </div>
      </div>

      {/* Activity draws its own modal chrome (overlay + labeled dialog), so it renders bare. */}
      {isHome || active === "activity" ? (
        <Outlet />
      ) : (
        <div className="ww-screen-overlay" onClick={() => navigate("/")}>
          <div
            className="ww-screen-panel"
            role="dialog"
            data-testid="screen-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <Outlet />
          </div>
        </div>
      )}

      {drawer && (
        <div className="wws-drawer-overlay" onClick={() => setDrawer(false)}>
          <div
            className="wws-drawer"
            role="dialog"
            aria-label="Menu"
            data-testid="nav-drawer"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="wws-drawer__head">
              {brand}
              <div className="wws-drawer__head-right">
                {qrButton("drawer-qr")}
                <TopNavIconButton
                  icon="x"
                  ariaLabel="Close menu"
                  onClick={() => setDrawer(false)}
                />
              </div>
            </div>
            {navItems}
          </div>
        </div>
      )}

      {picker && <PickRecipientModal mode={picker} onClose={() => setPicker(null)} />}
      {share && (
        <ShareTagModal
          handle={handle}
          onClose={() => setShare(false)}
          onScan={
            isMobile
              ? () => {
                  setShare(false)
                  setScan(true)
                }
              : undefined
          }
        />
      )}
      {scan && (
        <ScanScreen
          onClose={() => setScan(false)}
          onShowMyCode={() => {
            setScan(false)
            setShare(true)
          }}
        />
      )}
      {confirmingLogout && (
        <ConfirmLogoutModal onCancel={() => setConfirmingLogout(false)} onConfirm={logout} />
      )}
      {detailModals}
    </div>
  )
}

/** Destructive-confirm shape shared app-wide: red icon, question, consequence, one red action. */
function ConfirmLogoutModal({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <div className="ww-modal-overlay" onClick={onCancel}>
      <div
        className="ww-modal wws-logout"
        role="alertdialog"
        aria-label="Log out"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="wws-logout__icon" aria-hidden>
          <Icon name="x-octagon" size={22} color="#FF5C5C" />
        </span>
        <span className="zkm-type-title-sm" style={{ fontFamily: "var(--font-display)" }}>
          Log out?
        </span>
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          Your passkey stays on this device — you can sign back in anytime.
        </span>
        <DestructiveActionButton title="Log out" icon="arrow-right" onClick={onConfirm} />
        <button type="button" className="zkm-btn-reset wws-logout__cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function MenuGlyph(): ReactNode {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden>
      <path d="M4 7h16M4 12h16M4 17h16" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}
