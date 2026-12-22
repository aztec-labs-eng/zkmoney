import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface TopNavBarProps {
  title?: string
  titleNode?: ReactNode
  leading?: ReactNode
  trailing?: ReactNode
  className?: string
}

export function TopNavBar({ title, titleNode, leading, trailing, className }: TopNavBarProps) {
  return (
    <div className={["zkm-top-nav", className].filter(Boolean).join(" ")}>
      <div className="zkm-top-nav__center">
        {titleNode ?? <span className="zkm-top-nav__title">{title}</span>}
      </div>
      <div className="zkm-top-nav__slots">
        <div>{leading}</div>
        <div>{trailing}</div>
      </div>
    </div>
  )
}

export function TopNavBarStackedTitle({ name, handle }: { name: string; handle: string }) {
  return (
    <span className="zkm-top-nav__stacked">
      <span className="zkm-top-nav__title">{name}</span>
      <span className="zkm-top-nav__handle">{handle}</span>
    </span>
  )
}

export interface TopNavIconButtonProps {
  icon: string
  onClick?: () => void
  ariaLabel?: string
  disabled?: boolean
  testId?: string
  variant?: "glass" | "outline" | "brand" | "sheet"
  iconSize?: number
  badge?: ReactNode
  overlay?: ReactNode
  expanded?: boolean
  hasPopup?: "dialog" | "menu"
  controls?: string
}

export function TopNavIconButton({
  icon,
  onClick,
  ariaLabel,
  disabled,
  testId,
  variant = "glass",
  iconSize,
  badge,
  overlay,
  expanded,
  hasPopup,
  controls,
}: TopNavIconButtonProps) {
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-hover zkm-glass-circle zkm-top-nav-icon",
        {
          glass: "zkm-glass-circle--faint",
          outline: "zkm-top-nav-icon--outline",
          brand: "zkm-top-nav-icon--outline zkm-gradient-button",
          sheet: "zkm-top-nav-icon--sheet",
        }[variant],
      ].join(" ")}
      onClick={onClick}
      aria-label={ariaLabel ?? icon}
      aria-expanded={expanded}
      aria-haspopup={hasPopup}
      aria-controls={controls}
      disabled={disabled}
      data-testid={testId}
    >
      <Icon
        name={icon}
        size={iconSize ?? (variant === "glass" || variant === "sheet" ? 16 : 24)}
        color={variant === "sheet" ? "var(--text-primary)" : "var(--ink)"}
      />
      {overlay && <span className="zkm-top-nav-icon__overlay">{overlay}</span>}
      {badge && <span className="zkm-top-nav-icon__badge">{badge}</span>}
    </button>
  )
}

export interface ScreenNavBarProps {
  title: string
  subtitle?: string
  leadingIcon?: "back" | "close"
  onLeading?: () => void
  titleAlignment?: "center" | "leading"
  trailing?: ReactNode
  className?: string
}

export function ScreenNavBar({
  title,
  subtitle,
  leadingIcon = "back",
  onLeading,
  titleAlignment = "center",
  trailing,
  className,
}: ScreenNavBarProps) {
  const leadingButton = onLeading ? (
    <TopNavIconButton
      variant="sheet"
      icon={leadingIcon === "back" ? "arrow-left" : "x"}
      ariaLabel={leadingIcon === "back" ? "Back" : "Close"}
      onClick={onLeading}
    />
  ) : null
  const titleStack = (
    <span
      className="zkm-screen-nav__titles"
      style={{ alignItems: titleAlignment === "leading" ? "flex-start" : "center" }}
    >
      <span className="zkm-top-nav__title">{title}</span>
      {subtitle && <span className="zkm-top-nav__handle">{subtitle}</span>}
    </span>
  )
  if (titleAlignment === "leading") {
    return (
      <div
        className={["zkm-screen-nav zkm-screen-nav--leading", className].filter(Boolean).join(" ")}
      >
        {leadingButton}
        {titleStack}
        <span className="zkm-row-spacer" />
        {trailing}
      </div>
    )
  }
  return (
    <div className={["zkm-screen-nav", className].filter(Boolean).join(" ")}>
      <div className="zkm-screen-nav__center">{titleStack}</div>
      <div className="zkm-top-nav__slots">
        <div>{leadingButton}</div>
        <div>{trailing}</div>
      </div>
    </div>
  )
}
