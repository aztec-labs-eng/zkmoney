import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface TopBarProps {
  /** Start of the bar, such as the phone search field; the actions stay at the end. */
  leading?: ReactNode
  /** Actions, right-aligned: TopNavIconButtons and an AccountPill. */
  children: ReactNode
  className?: string
}

/** The shell's action bar above the content. */
export function TopBar({ leading, children, className }: TopBarProps) {
  return (
    <div className={["zkm-top-bar", className].filter(Boolean).join(" ")}>
      {leading && <div className="zkm-top-bar__leading">{leading}</div>}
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
