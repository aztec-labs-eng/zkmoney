import type { ReactNode } from "react"
import { GlassCircleButton } from "./GlassCircle"
import { Icon } from "./Icon"

export interface TopNavBarProps {
  /** Plain title, or use `titleNode` for a custom center (e.g. TopNavBarStackedTitle). */
  title?: string
  titleNode?: ReactNode
  leading?: ReactNode
  trailing?: ReactNode
  className?: string
}

/** Centered-title top nav for tab screens; title stays true-center regardless of slot widths. */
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

/** Two-line center title: name over muted @handle. */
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
  /**
   * "glass" for phone nav bars; "outline" is the shell's action-bar circle; "brand" fills it with
   * the brand gradient, as the phone's account button; "sheet" is a modal's 36px back or close
   * (Paper 1H3W-7).
   */
  variant?: "glass" | "outline" | "brand" | "sheet"
  /** The glyph's size, for a glyph whose drawing fills more of its box than its neighbors'. */
  iconSize?: number
  /** Pinned to the top-right corner, such as a CountBadge. */
  badge?: ReactNode
  /** Laid over the whole circle without catching the pointer, such as a progress ring. */
  overlay?: ReactNode
  expanded?: boolean
  hasPopup?: "dialog" | "menu"
  controls?: string
}

/** 40px circle icon button for nav bars and the shell's action bar. */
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
  /** Leading glass button glyph. Default "back". */
  leadingIcon?: "back" | "close"
  /** Omit to hide the leading button (title position is preserved). */
  onLeading?: () => void
  titleAlignment?: "center" | "leading"
  trailing?: ReactNode
  className?: string
}

/** Standard nav bar for full-screen/modal screens: glass back/close button + title (+subtitle) + trailing slot. */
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
    <GlassCircleButton onClick={onLeading} ariaLabel={leadingIcon === "back" ? "Back" : "Close"}>
      <Icon
        name={leadingIcon === "back" ? "arrow-left" : "x"}
        size={leadingIcon === "back" ? 16 : 14}
        color="var(--ink)"
      />
    </GlassCircleButton>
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
