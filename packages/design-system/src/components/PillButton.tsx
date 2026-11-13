import { Icon } from "./Icon"

export interface PillButtonProps {
  label: string
  onClick: () => void
  /** Before the label, such as "download". */
  icon?: string
  /** After the label, such as the "arrow-right-s-line" chevron of "View all". */
  trailingIcon?: string
  ariaLabel?: string
  /** "md" is the larger capsule a page header's own action uses, as "Add contact +". Default "sm". */
  size?: "sm" | "md"
}

/** A small glass capsule button: "View all", "Create link", "New request", "Export CSV". */
export function PillButton({
  label,
  onClick,
  icon,
  trailingIcon,
  ariaLabel,
  size = "sm",
}: PillButtonProps) {
  const glyph = size === "md" ? 14 : 12
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-pressable zkm-shell-pill",
        icon && !trailingIcon && "zkm-shell-pill--leading",
        !icon && !trailingIcon && "zkm-shell-pill--plain",
        size === "md" && "zkm-shell-pill--md",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {icon && <Icon name={icon} size={glyph} />}
      {label}
      {trailingIcon && <Icon name={trailingIcon} size={glyph} />}
    </button>
  )
}
