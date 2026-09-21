import type { ReactNode } from "react"
import confetti from "../assets/confetti.png"
import iconKey from "../assets/icon-key.svg"
import logoMark from "../assets/logo-mark.svg"
import bgGradient from "../assets/bg-gradient.svg"
import { DEV_TOOLS_ENABLED, type WaitlistUser } from "../mocks"
import { useApp } from "../state/app"

const DOCS_URL = "https://download.zk.money/docs"

/** Purple/blue glow anchored to the bottom of the viewport, per the Figma gradient frame. */
export function Backdrop({ dim = false }: { dim?: boolean }) {
  return (
    <div className={"lcw-bg" + (dim ? " lcw-bg--dim" : "")} aria-hidden>
      <img className="lcw-bg__glow" src={bgGradient} alt="" />
    </div>
  )
}

/** Static confetti from the Figma success frames, anchored top-centre-right behind the content. */
export function ConfettiBackdrop() {
  return <img className="lcw-confetti-static" src={confetti} alt="" aria-hidden />
}

export function DocsLink() {
  return (
    <a className="lcw-doclink" href={DOCS_URL} target="_blank" rel="noreferrer">
      How it works
    </a>
  )
}

export function StatusBadge() {
  return (
    <div className="lcw-status">
      <span className="lcw-status__dot" />
      <span className="lcw-status__label">EARLY ACCESS</span>
      <span className="lcw-status__value">OPEN</span>
    </div>
  )
}

/** Landing header: zk.money app-icon logo + wordmark. */
export function LandingHeader({ onSignIn }: { onSignIn?: () => void }) {
  return (
    <header className="lcw-header">
      <div className="lcw-logo-group">
        <div className="lcw-logo-tile">
          <img className="lcw-logo-tile__coins" src={logoMark} alt="" />
          <span className="lcw-logo-tile__zk">zk.</span>
          <span className="lcw-logo-tile__money">money</span>
        </div>
        <span className="lcw-logo-text__name">zk.money</span>
      </div>
      <div className="lcw-header__actions">
        <DocsLink />
        {onSignIn && (
          <GlassPill className="lcw-header__signin" onClick={onSignIn}>
            Sign in
            <img src={iconKey} alt="" width={16} height={16} />
          </GlassPill>
        )}
      </div>
    </header>
  )
}

/** Verified header: gradient letter avatar + @handle over .zk.money, docs link, Sign in pill. */
export function VerifiedHeader({ user, onSignIn }: { user: WaitlistUser; onSignIn?: () => void }) {
  const { toggleDevWindow } = useApp()
  return (
    <header className="lcw-header">
      <div className="lcw-logo-group">
        <span
          className="lcw-avatar lcw-avatar--letter"
          onClick={DEV_TOOLS_ENABLED ? toggleDevWindow : undefined}
          style={DEV_TOOLS_ENABLED ? { cursor: "pointer" } : undefined}
        >
          {user.handle.charAt(0).toUpperCase()}
        </span>
        <div className="lcw-logo-text">
          <span className="lcw-logo-text__name">@{user.handle}</span>
          <span className="lcw-logo-text__tag">.zk.money</span>
        </div>
      </div>
      <div className="lcw-header__actions">
        <DocsLink />
        {onSignIn && (
          <GlassPill className="lcw-header__signin" onClick={onSignIn}>
            Sign in
            <img src={iconKey} alt="" width={16} height={16} />
          </GlassPill>
        )}
      </div>
    </header>
  )
}

/** Header once the user has joined: avatar + @handle + tag. Avatar toggles the dev window. */
export function UserHeader({ user, status }: { user: WaitlistUser; status?: ReactNode }) {
  const { toggleDevWindow } = useApp()
  return (
    <header className="lcw-header">
      <div className="lcw-logo-group">
        <img
          className="lcw-avatar"
          src={user.avatarUrl}
          alt=""
          draggable={false}
          onClick={DEV_TOOLS_ENABLED ? toggleDevWindow : undefined}
          style={DEV_TOOLS_ENABLED ? { cursor: "pointer" } : undefined}
        />
        <div className="lcw-logo-text">
          <span className="lcw-logo-text__name">@{user.handle}</span>
          <span className="lcw-logo-text__tag">.zk.money</span>
        </div>
      </div>
      <div className="lcw-header__actions">
        <DocsLink />
        <StatusBadge />
      </div>
    </header>
  )
}

export function GradientButton({
  children,
  onClick,
  disabled,
  className,
}: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  className?: string
}) {
  return (
    <button
      className={"lcw-btn-gradient" + (className ? ` ${className}` : "")}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  )
}

export function GlassPill({
  children,
  onClick,
  disabled,
  className,
  title,
}: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  className?: string
  title?: string
}) {
  return (
    <button
      className={"lcw-btn-glass" + (className ? ` ${className}` : "")}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {children}
    </button>
  )
}

export function XGlyph({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M17.9 2h3.4l-7.6 8.7L22.7 22h-6.9l-5.4-7.1L4.2 22H.8l8.1-9.3L1.4 2h7.1l4.9 6.5L17.9 2Zm-1.2 18h1.9L6.4 3.9H4.3L16.7 20Z" />
    </svg>
  )
}
