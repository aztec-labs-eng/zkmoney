import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface PayOptionRowProps {
  /** The 40px tile at the start: an icon on the tile fill, or a logo or brand tile in its place. */
  icon: ReactNode
  title: string
  /** A short line under the title. */
  subtitle?: ReactNode
  /** A capsule after the title, as "Recommended". */
  badge?: string
  /** The option to take first: an indigo edge round the row. */
  recommended?: boolean
  /** In place of the chevron, as a spinner while the option gets ready. */
  trailing?: ReactNode
  onClick: () => void
  disabled?: boolean
  testId?: string
}

/** One way to pay, as a payer picks it: a tile, a title over a line, and a chevron. */
export function PayOptionRow({
  icon,
  title,
  subtitle,
  badge,
  recommended = false,
  trailing,
  onClick,
  disabled,
  testId,
}: PayOptionRowProps) {
  return (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable zkm-pay-option${
        recommended ? " zkm-pay-option--recommended" : ""
      }`}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
    >
      <span className="zkm-pay-option__tile">{icon}</span>
      <span className="zkm-pay-option__text">
        <span className="zkm-pay-option__title-row">
          <b>{title}</b>
          {badge && <span className="zkm-pay-option__badge">{badge}</span>}
        </span>
        {subtitle && <span className="zkm-pay-option__subtitle">{subtitle}</span>}
      </span>
      {trailing ?? <Icon name="arrow-right-s-line" size={20} color="var(--text-primary)" />}
    </button>
  )
}
