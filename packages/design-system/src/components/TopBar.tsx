import { useEffect, useRef, useState, type ReactNode } from "react"
import { Icon } from "./Icon"

export interface TopBarProps {
  /** Start of the bar, such as the phone search field; the actions stay at the end. */
  leading?: ReactNode
  /**
   * With no `banner`, `leading` takes all the room the actions leave, and its own line under them
   * once its minimum no longer fits beside them.
   */
  leadingGrows?: boolean
  /** Actions, right-aligned: TopNavIconButtons and an AccountPill. */
  children: ReactNode
  /**
   * A status, such as a running transaction, centered in the room the actions leave from the bar's
   * top edge: shrinking before they do, and on its own line under them once its minimum no longer fits.
   */
  banner?: ReactNode
  className?: string
}

/** The shell's action bar above the content. */
export function TopBar({ leading, leadingGrows, children, banner, className }: TopBarProps) {
  const bannerRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const [wrapped, setWrapped] = useState(false)
  const hasBanner = banner !== undefined
  const grows = !!leading && !!leadingGrows && !hasBanner

  // Marks the bar while the banner has its own line, so the banner can lay out for a full line.
  useEffect(() => {
    const own = bannerRef.current
    const actions = actionsRef.current
    if (!hasBanner || !own || !actions || typeof ResizeObserver === "undefined") return
    const measure = () =>
      setWrapped(own.getBoundingClientRect().top >= actions.getBoundingClientRect().bottom)
    const observer = new ResizeObserver(measure)
    observer.observe(own)
    observer.observe(actions.parentElement ?? actions)
    return () => observer.disconnect()
  }, [hasBanner])

  return (
    <div
      className={[
        "zkm-top-bar",
        hasBanner && "zkm-top-bar--banner",
        hasBanner && wrapped && "zkm-top-bar--banner-wrapped",
        grows && "zkm-top-bar--leading-grows",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {leading && <div className="zkm-top-bar__leading">{leading}</div>}
      {hasBanner && (
        <div className="zkm-top-bar__banner" ref={bannerRef}>
          {banner}
        </div>
      )}
      <div className="zkm-top-bar__actions" ref={actionsRef}>
        {children}
      </div>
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
          ? "zkm-btn-reset zkm-hover zkm-account-pill"
          : "zkm-btn-reset zkm-hover zkm-account-pill zkm-account-pill--plain"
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
          name={menu?.expanded ? "chevron-up" : "chevron-down"}
          size={16}
          className="zkm-account-pill__chevron"
        />
      )}
    </button>
  )
}
