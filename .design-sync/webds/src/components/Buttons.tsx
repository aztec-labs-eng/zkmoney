import type { CSSProperties, ReactNode } from "react"
import { Glass } from "@samasante/liquid-glass"
import { Icon } from "./Icon"

export interface PrimaryGradientButtonProps {
  title: string
  buttonStyle?: "gradient" | "dark"
  trailingIcon?: string
  isLoading?: boolean
  isDisabled?: boolean
  onClick?: () => void
  className?: string
  style?: CSSProperties
}

const DARK_GLASS_OPTICS = {
  strength: 0.05,
  bend: 0.45,
  curvature: 0.3,
  dispersion: 0.32,
  frost: 6,
  sheen: 0.32,
  brightness: 0,
}

export function PrimaryGradientButton({
  title,
  buttonStyle = "gradient",
  trailingIcon,
  isLoading = false,
  isDisabled = false,
  onClick,
  className,
  style,
}: PrimaryGradientButtonProps) {
  const disabled = isLoading || isDisabled
  const label = (
    <span className="zkm-primary-btn__label" style={isLoading ? { opacity: 0 } : undefined}>
      {title}
      {trailingIcon && <Icon name={trailingIcon} size={18} />}
    </span>
  )
  if (buttonStyle === "dark") {
    return (
      <Glass
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        className={["zkm-btn-reset zkm-pressable zkm-primary-btn", disabled ? "zkm-primary-btn--disabled" : "", className]
          .filter(Boolean)
          .join(" ")}
        style={{ background: "rgba(16, 16, 20, 0.35)", ...style }}
        optics={DARK_GLASS_OPTICS}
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
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-pressable zkm-primary-btn",
        "zkm-primary-btn--gradient",
        disabled ? "zkm-primary-btn--disabled" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      disabled={disabled}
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
  onClick?: () => void
  className?: string
}

export function DestructiveActionButton({ title, icon = "trash", onClick, className }: DestructiveActionButtonProps) {
  return (
    <button
      type="button"
      className={["zkm-btn-reset zkm-pressable zkm-destructive-btn", className].filter(Boolean).join(" ")}
      onClick={onClick}
    >
      <span>{title}</span>
      <Icon name={icon} size={16} />
    </button>
  )
}

export interface GradientToggleProps {
  isOn: boolean
  onChange?: (on: boolean) => void
  className?: string
}

export function GradientToggle({ isOn, onChange, className }: GradientToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      className={["zkm-btn-reset zkm-toggle", isOn ? "zkm-toggle--on" : "", className].filter(Boolean).join(" ")}
      onClick={() => onChange?.(!isOn)}
    >
      <span className="zkm-toggle__knob" />
    </button>
  )
}

export interface HomeQuickAction {
  title: string
  icon: string
  onClick?: () => void
}

export interface HomeQuickActionsRowProps {
  actions: HomeQuickAction[]
  className?: string
}

export function HomeQuickActionsRow({ actions, className }: HomeQuickActionsRowProps) {
  return (
    <div className={["zkm-quick-actions", className].filter(Boolean).join(" ")}>
      {actions.map((a) => (
        <button key={a.title} type="button" className="zkm-btn-reset zkm-pressable zkm-quick-action" onClick={a.onClick}>
          <span className="zkm-quick-action__tile">
            <Icon name={a.icon} size={26} color="#fff" />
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
  onSelect?: (value: number) => void
  className?: string
}

export function AmountChipRow({ values, glass = true, onSelect, className }: AmountChipRowProps) {
  return (
    <div className={["zkm-amount-chips", className].filter(Boolean).join(" ")}>
      {values.map((v) => (
        <button
          key={v}
          type="button"
          className={`zkm-btn-reset zkm-pressable zkm-amount-chip ${glass ? "zkm-amount-chip--glass" : "zkm-amount-chip--flat"}`}
          onClick={() => onSelect?.(v)}
        >
          ${v}
        </button>
      ))}
    </div>
  )
}
