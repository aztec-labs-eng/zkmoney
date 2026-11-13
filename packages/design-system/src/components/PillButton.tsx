import { Icon } from "./Icon"

export interface PillButtonProps {
  label: string
  /** Glyph after the label. */
  icon?: string
  onClick: () => void
}

/** A capsule button for a page's own action, as "Add contact +" beside a page title. */
export function PillButton({ label, icon, onClick }: PillButtonProps) {
  return (
    <button type="button" className="zkm-btn-reset zkm-pressable zkm-pill-button" onClick={onClick}>
      {label}
      {icon && <Icon name={icon} size={14} />}
    </button>
  )
}
