import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface TopBarProps {
  /** Start of the bar, such as the phone search field; the actions stay at the end. */
  leading?: ReactNode
  /** Actions, right-aligned: TopNavIconButtons and an AccountPill. */
  children: ReactNode
  /**
   * A status, such as a running transaction, in the room the actions leave: left of them, shrinking
   * before they do, and on its own line under them once even its minimum width no longer fits.
   */
  banner?: ReactNode
  className?: string
}

/** The shell's action bar above the content. */
export function TopBar({ leading, children, banner, className }: TopBarProps) {
  return (
    <div
      className={["zkm-top-bar", banner !== undefined && "zkm-top-bar--banner", className]
        .filter(Boolean)
        .join(" ")}
    >
      {leading && <div className="zkm-top-bar__leading">{leading}</div>}
      {banner !== undefined && <div className="zkm-top-bar__banner">{banner}</div>}
      <div className="zkm-top-bar__actions">{children}</div>
    </div>
  )
}

export interface AccountPillProps {
  name: string
  /** Muted line under the name, such as ".zk.money". */
  domain?: string
  /** A 32px avatar, such as GradientInitialAvatar size 32. */
  avatar: ReactNode
  /** Trailing down chevron, for a pill that opens a menu. */
  chevron?: boolean
  onClick?: () => void
  ariaLabel: string
}

/** The signed-in account in the action bar: avatar, name over domain. Avatar only on a phone. */
export function AccountPill({
  name,
  domain,
  avatar,
  chevron,
  onClick,
  ariaLabel,
}: AccountPillProps) {
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-account-pill"
      onClick={onClick}
      aria-label={ariaLabel}
    >
      {avatar}
      <span className="zkm-account-pill__text">
        <span className="zkm-account-pill__name">{name}</span>
        {domain && <span className="zkm-account-pill__domain">{domain}</span>}
      </span>
      {chevron && <Icon name="arrow-down-s-line" size={16} className="zkm-account-pill__chevron" />}
    </button>
  )
}
