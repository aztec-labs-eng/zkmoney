import type { CSSProperties } from "react"
import { Glass, type GlassOptics } from "@samasante/liquid-glass"
import { Icon } from "./Icon"

export interface PrimaryGradientButtonProps {
  title: string
  /**
   * "gradient" = brand purple→cyan primary; "secondary" = flat `--surface-strong` capsule with no
   * border, for the action beside or under the primary; "danger" = pink capsule; "plain" = flat
   * gray capsule for a sheet whose only action is to close it.
   */
  buttonStyle?: "gradient" | "secondary" | "danger" | "plain"
  /** Leading icon name (e.g. "arrow-square-out", "copy"). */
  leadingIcon?: string
  /** The leading icon's size in px, where it is a glyph rather than an arrow, as Share's 20. */
  leadingIconSize?: number
  /** Trailing icon name (e.g. "arrow-right"). */
  trailingIcon?: string
  isLoading?: boolean
  isDisabled?: boolean
  /** Looks disabled but still takes the tap, so the form can point at what is missing. */
  isDimmed?: boolean
  onClick?: () => void
  /** A page to open in a new tab: the button is a link to it, and `onClick` runs as it opens. */
  href?: string
  className?: string
  style?: CSSProperties
  /** Stable hook for the e2e. Set it on CTAs that drive a flow, so a copy change is not a red suite. */
  testId?: string
  /** The button's name where an icon stands for a word of the title, as Share on X's logo. */
  ariaLabel?: string
}

/** Tint and optics of the "secondary" capsule's glass: flat, no bend, no rim. */
const GLASS_STYLES = {
  secondary: {
    tint: "var(--glass-secondary-tint)",
    optics: {
      strength: 0,
      dispersion: 0,
      frost: 6,
      brightness: 0,
      glow: 0,
      sheen: 0,
      specular: 0,
    },
  },
} satisfies Record<string, { tint: string; optics: Partial<GlassOptics> }>

/** Full-width 48px capsule CTA in one of the `buttonStyle`s. */
export function PrimaryGradientButton({
  title,
  buttonStyle = "gradient",
  leadingIcon,
  leadingIconSize,
  trailingIcon,
  isLoading = false,
  isDisabled = false,
  isDimmed = false,
  onClick,
  href,
  className,
  style,
  testId,
  ariaLabel,
}: PrimaryGradientButtonProps) {
  const disabled = isLoading || isDisabled
  const looksOff = disabled || isDimmed
  const [leadingSize, trailingSize] = buttonStyle === "secondary" ? [14, 14] : [24, 18]
  const label = (
    <span className="zkm-primary-btn__label" style={isLoading ? { opacity: 0 } : undefined}>
      {leadingIcon && <Icon name={leadingIcon} size={leadingIconSize ?? leadingSize} />}
      {title}
      {trailingIcon && <Icon name={trailingIcon} size={trailingSize} />}
    </span>
  )
  if (buttonStyle === "secondary") {
    const glass = GLASS_STYLES[buttonStyle]
    return (
      <Glass
        role="button"
        data-testid={testId}
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        aria-label={ariaLabel}
        className={[
          "zkm-btn-reset zkm-pressable zkm-hover zkm-primary-btn",
          `zkm-primary-btn--${buttonStyle}`,
          looksOff ? "zkm-primary-btn--disabled" : "",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        // Glass pins display:inline-block inline; restore the class's flex centering via the style prop.
        style={{ display: "flex", backgroundColor: glass.tint, ...style }}
        optics={glass.optics}
        onClick={disabled ? undefined : onClick}
        onKeyDown={(e) => {
          if (disabled || (e.key !== "Enter" && e.key !== " ")) return
          e.preventDefault()
          onClick?.()
        }}
      >
        {label}
        {isLoading && <span className="zkm-spinner" aria-label="Loading" />}
      </Glass>
    )
  }
  const classes = [
    "zkm-btn-reset zkm-pressable zkm-hover zkm-primary-btn",
    buttonStyle === "gradient" ? "zkm-gradient-button" : `zkm-primary-btn--${buttonStyle}`,
    looksOff ? "zkm-primary-btn--disabled" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ")
  if (href && !disabled)
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        data-testid={testId}
        className={classes}
        onClick={onClick}
        style={style}
      >
        {label}
      </a>
    )
  return (
    <button
      type="button"
      data-testid={testId}
      className={classes}
      disabled={disabled}
      aria-disabled={isDimmed || undefined}
      aria-label={ariaLabel}
      onClick={onClick}
      style={style}
    >
      {label}
      {isLoading && <span className="zkm-spinner" aria-label="Loading" />}
    </button>
  )
}

export interface DestructiveActionButtonProps {
  title: string
  /** Trailing icon. Default "trash". */
  icon?: string
  /**
   * "leading" puts the icon in a pink disc before the label on a 60px outlined row, as Settings'
   * "Log out". Default "trailing".
   */
  iconPosition?: "trailing" | "leading"
  onClick?: () => void
  className?: string
}

/** Full-width destructive action row — pink label + icon on translucent pink surface. */
export function DestructiveActionButton({
  title,
  icon = "trash",
  iconPosition = "trailing",
  onClick,
  className,
}: DestructiveActionButtonProps) {
  const leading = iconPosition === "leading"
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-pressable zkm-destructive-btn",
        leading && "zkm-destructive-btn--leading",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={onClick}
    >
      {leading && (
        <span className="zkm-destructive-btn__badge" aria-hidden="true">
          <Icon name={icon} size={18} />
        </span>
      )}
      <span>{title}</span>
      {!leading && <Icon name={icon} size={16} />}
    </button>
  )
}

export interface GradientToggleProps {
  isOn: boolean
  onChange?: (on: boolean) => void
  className?: string
  /** Names the switch when no visible label is tied to it, as the label of the row it ends. */
  ariaLabel?: string
}

/** Pill on/off toggle — brand-gradient track when on. 64x28 track, 39x24 knob. */
export function GradientToggle({ isOn, onChange, className, ariaLabel }: GradientToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-label={ariaLabel}
      className={["zkm-btn-reset zkm-hover zkm-toggle", isOn ? "zkm-toggle--on" : "", className]
        .filter(Boolean)
        .join(" ")}
      onClick={() => onChange?.(!isOn)}
    >
      <span className="zkm-toggle__knob" />
    </button>
  )
}

export interface HomeQuickAction {
  title: string
  /** Icon name (canonical or SF Symbol alias). */
  icon: string
  /** Grayed out and inert — for actions not yet available. */
  disabled?: boolean
  onClick?: () => void
}

export interface HomeQuickActionsRowProps {
  actions: HomeQuickAction[]
  /** "md" (default) shares the row's width; "lg" is a fixed 64px tile in a 70px column. */
  size?: "md" | "lg"
  className?: string
}

/** Home-screen quick-action tiles: icon tile + caption below, equal widths. */
export function HomeQuickActionsRow({ actions, size = "md", className }: HomeQuickActionsRowProps) {
  return (
    <div
      className={["zkm-quick-actions", size === "lg" && "zkm-quick-actions--lg", className]
        .filter(Boolean)
        .join(" ")}
    >
      {actions.map((a) => (
        <button
          key={a.title}
          type="button"
          disabled={a.disabled}
          className={[
            "zkm-btn-reset zkm-quick-action",
            a.disabled ? "zkm-quick-action--disabled" : "zkm-pressable",
          ].join(" ")}
          onClick={a.disabled ? undefined : a.onClick}
        >
          <span className="zkm-quick-action__tile">
            <Icon
              name={a.icon}
              size={size === "lg" ? 32 : 26}
              color={
                !a.disabled
                  ? "var(--text-primary)"
                  : size === "lg"
                  ? "var(--hero-action-disabled-ink)"
                  : "var(--brand-disabled-text)"
              }
            />
          </span>
          <span className="zkm-quick-action__caption">{a.title}</span>
        </button>
      ))}
    </div>
  )
}

export interface AmountChipRowProps {
  /** Quick-fill dollar values, e.g. [10, 25, 50, 100]. */
  values: number[]
  /** Liquid-glass capsule (default) vs flat fill for non-aurora surfaces. */
  glass?: boolean
  /** Highlighted chip (controlled; brand-gradient fill). */
  selectedValue?: number
  /** Chips shown but not selectable, e.g. amounts under a live minimum. */
  disabledValues?: number[]
  onSelect?: (value: number) => void
  className?: string
}

/** Row of quick-fill amount chips ("$10" "$25" …) on the send-amount screen. */
export function AmountChipRow({
  values,
  glass = true,
  selectedValue,
  disabledValues = [],
  onSelect,
  className,
}: AmountChipRowProps) {
  return (
    <div className={["zkm-amount-chips", className].filter(Boolean).join(" ")}>
      {values.map((v) => {
        const disabled = disabledValues.includes(v)
        return (
          <button
            key={v}
            type="button"
            className={[
              "zkm-btn-reset zkm-amount-chip",
              disabled ? "zkm-amount-chip--disabled" : "zkm-pressable",
              glass ? "zkm-amount-chip--glass" : "zkm-amount-chip--flat",
              v === selectedValue ? "zkm-amount-chip--selected" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            aria-pressed={v === selectedValue || undefined}
            aria-disabled={disabled || undefined}
            onClick={disabled ? undefined : () => onSelect?.(v)}
          >
            ${v}
          </button>
        )
      })}
    </div>
  )
}
