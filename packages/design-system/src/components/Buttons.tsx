import type { CSSProperties } from "react"
import { Glass, type GlassOptics } from "@samasante/liquid-glass"
import { Icon } from "./Icon"

export interface PrimaryGradientButtonProps {
  title: string
  buttonStyle?: "gradient" | "secondary" | "danger" | "plain"
  leadingIcon?: string
  leadingIconSize?: number
  trailingIcon?: string
  isLoading?: boolean
  isDisabled?: boolean
  isDimmed?: boolean
  onClick?: () => void
  href?: string
  className?: string
  style?: CSSProperties
  testId?: string
  ariaLabel?: string
}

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
  icon?: string
  iconPosition?: "trailing" | "leading"
  onClick?: () => void
  className?: string
}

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
  ariaLabel?: string
}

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
  icon: string
  disabled?: boolean
  onClick?: () => void
}

export interface HomeQuickActionsRowProps {
  actions: HomeQuickAction[]
  size?: "md" | "lg"
  className?: string
}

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
  values: number[]
  glass?: boolean
  selectedValue?: number
  disabledValues?: number[]
  onSelect?: (value: number) => void
  className?: string
}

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
