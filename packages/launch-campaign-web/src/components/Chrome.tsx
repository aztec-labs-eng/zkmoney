import type { ReactNode } from "react"
import { useApp } from "../state/AppContext"
import { landing } from "../copy"
import appIcon from "../assets/app-icon.png"
import bgGlow from "../assets/bg-glow.svg"

/** Glass pill "● EARLY ACCESS OPEN" with the slow-blinking dot (ULT-560 Screen 1). */
export function StatusChip() {
  return (
    <div className="lc-status-chip">
      <span className="lc-status-chip__dot" />
      <span className="lc-status-chip__dim">{landing.badgeStatus}</span>
      <span>{landing.badgeStatusOpen}</span>
    </div>
  )
}

/** Landing header: zk.money brand mark left, status chip right. */
export function BrandHeader() {
  return (
    <header className="lc-header">
      <div className="lc-header__brand">
        <img className="lc-header__tile" src={appIcon} alt="zk.money" />
        <div className="lc-header__names">
          <span className="lc-header__title">zk.money</span>
          <span className="lc-header__by">BY AZTEC LABS</span>
        </div>
      </div>
      <StatusChip />
    </header>
  )
}

/** Post-signup header: avatar + @handle / .zk.money left, status chip right. */
export function UserHeader() {
  const { user } = useApp()
  return (
    <header className="lc-header">
      <div className="lc-header__brand">
        <img className="lc-header__avatar" src={user.avatarUrl} alt="" />
        <div className="lc-header__names">
          <span className="lc-header__title">@{user.handle}</span>
          <span className="lc-header__tag">.zk.money</span>
        </div>
      </div>
      <StatusChip />
    </header>
  )
}

/** Purple/blue glow anchored to the bottom of the frame, clipped like the Figma `gradient` layer. */
export function GlowBackdrop({ opacity = 0.65 }: { opacity?: number }) {
  return (
    <div className="lc-glow" style={{ opacity }} aria-hidden>
      <img src={bgGlow} alt="" />
    </div>
  )
}

/** 1280-wide design stage centered in the viewport; screens position their content inside it. */
export function Frame({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={["lc-frame", className].filter(Boolean).join(" ")}>
      <div className="lc-frame__inner">{children}</div>
    </div>
  )
}
