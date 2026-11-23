import { CountBadge } from "./CountBadge"
import { Icon } from "./Icon"

export interface PillButtonProps {
  label: string
  onClick: () => void
  /** Before the label, such as "download". */
  icon?: string
  /** After the label, such as the "arrow-right-s-line" chevron of "View all". */
  trailingIcon?: string
  ariaLabel?: string
  /**
   * "md" is the larger capsule a page header's own action uses, as "Add contact +". "control" is
   * the brighter 32px capsule that opens a panel over the page, as "Filters". Default "sm".
   */
  size?: "sm" | "md" | "control"
  /** A small brand capsule after the label, as the number of filters applied. */
  count?: number
  ariaExpanded?: boolean
  ariaControls?: string
  ariaHasPopup?: "dialog" | "menu" | "listbox"
  /** Shows only `icon`; the label becomes the accessible name. */
  iconOnly?: boolean
  /** "brand" fills it with the brand gradient, as the View beside a Decline. Default "neutral". */
  tone?: "neutral" | "brand"
  disabled?: boolean
}

/** A small glass capsule button: "View all", "Create link", "New request", "Export CSV", "Filters". */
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
        tone === "brand" && "zkm-shell-pill--brand zkm-on-brand",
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
