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
  /** Muted text after the name, such as ".zk.money": under it beside an avatar, on its line without one. */
  domain?: string
  /** A 32px avatar, such as GradientInitialAvatar size 32. Without one the pill is a plain capsule reading "name.domain". */
  avatar?: ReactNode
  /** Trailing down chevron, for a pill that opens a menu. */
  chevron?: boolean
  onClick?: () => void
  ariaLabel: string
  /** The pill opens a menu: whether it is open, and the menu's id. */
  menu?: { expanded: boolean; controls: string }
}

/** The signed-in account in the action bar: avatar, name over domain. Avatar only on a phone. */
export function AccountPill({
  name,
  domain,
  avatar,
  chevron,
  onClick,
  ariaLabel,
  menu,
}: AccountPillProps) {
  return (
    <button
      type="button"
      className={
        avatar
          ? "zkm-btn-reset zkm-account-pill"
          : "zkm-btn-reset zkm-account-pill zkm-account-pill--plain"
      }
      onClick={onClick}
      aria-label={ariaLabel}
      aria-haspopup={menu ? "menu" : undefined}
      aria-expanded={menu?.expanded}
      aria-controls={menu?.expanded ? menu.controls : undefined}
    >
      {avatar}
      <span className="zkm-account-pill__text">
        <span className="zkm-account-pill__name">{name}</span>
        {domain && <span className="zkm-account-pill__domain">{domain}</span>}
      </span>
      {chevron && (
        <Icon
          name={menu?.expanded ? "arrow-up-s-line" : "arrow-down-s-line"}
          size={16}
          className="zkm-account-pill__chevron"
        />
      )}
    </button>
  )
}
