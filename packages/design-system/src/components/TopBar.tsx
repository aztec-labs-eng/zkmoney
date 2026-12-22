import { useEffect, useRef, useState, type ReactNode } from "react"
import { Icon } from "./Icon"

export interface TopBarProps {
  leading?: ReactNode
  leadingGrows?: boolean
  children: ReactNode
  banner?: ReactNode
  className?: string
}

export function TopBar({ leading, leadingGrows, children, banner, className }: TopBarProps) {
  const bannerRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const [wrapped, setWrapped] = useState(false)
  const hasBanner = banner !== undefined
  const grows = !!leading && !!leadingGrows && !hasBanner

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
  domain?: string
  avatar?: ReactNode
  chevron?: boolean
  onClick?: () => void
  ariaLabel: string
  menu?: { expanded: boolean; controls: string }
}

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
