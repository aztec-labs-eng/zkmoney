import { CountBadge } from "./CountBadge"
import { Icon } from "./Icon"

export interface PillButtonProps {
  label: string
  onClick: () => void
  icon?: string
  trailingIcon?: string
  ariaLabel?: string
  size?: "sm" | "md" | "control"
  count?: number
  ariaExpanded?: boolean
  ariaControls?: string
  ariaHasPopup?: "dialog" | "menu" | "listbox"
  iconOnly?: boolean
  tone?: "neutral" | "brand"
  disabled?: boolean
}

export function PillButton({
  label,
  onClick,
  icon,
  trailingIcon,
  ariaLabel,
  size = "sm",
  count,
  ariaExpanded,
  ariaControls,
  ariaHasPopup,
  iconOnly = false,
  tone = "neutral",
  disabled,
}: PillButtonProps) {
  const glyph = { sm: 12, md: 16, control: 16 }[size]
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-pressable zkm-hover zkm-shell-pill",
        icon && !trailingIcon && "zkm-shell-pill--leading",
        !icon && !trailingIcon && "zkm-shell-pill--plain",
        size === "md" && "zkm-shell-pill--md",
        size === "control" && "zkm-shell-pill--control",
        iconOnly && "zkm-shell-pill--icon",
        tone === "brand" && "zkm-gradient-button",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={ariaLabel ?? (iconOnly ? label : undefined)}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      aria-haspopup={ariaHasPopup}
      disabled={disabled}
      onClick={onClick}
    >
      {icon && <Icon name={icon} size={glyph} />}
      {!iconOnly && label}
      {trailingIcon && <Icon name={trailingIcon} size={glyph} />}
      {count !== undefined && <CountBadge count={count} size="sm" />}
    </button>
  )
}
