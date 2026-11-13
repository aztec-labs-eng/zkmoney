import { Icon } from "./Icon"

export interface PillButtonProps {
  label: string
  onClick: () => void
  /** Before the label, such as "download". */
  icon?: string
  /** After the label, such as the "arrow-right-s-line" chevron of "View all". */
  trailingIcon?: string
  ariaLabel?: string
}

/** A small glass capsule button: "View all", "Create link", "New request", "Export CSV". */
export function PillButton({ label, onClick, icon, trailingIcon, ariaLabel }: PillButtonProps) {
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-pressable zkm-shell-pill",
        icon && !trailingIcon && "zkm-shell-pill--leading",
        !icon && !trailingIcon && "zkm-shell-pill--plain",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {icon && <Icon name={icon} size={12} />}
      {label}
      {trailingIcon && <Icon name={trailingIcon} size={12} />}
    </button>
  )
}
