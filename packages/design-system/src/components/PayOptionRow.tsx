import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface PayOptionRowProps {
  icon: ReactNode
  title: string
  subtitle?: ReactNode
  badge?: string
  recommended?: boolean
  trailing?: ReactNode
  onClick: () => void
  disabled?: boolean
  testId?: string
}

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
      {trailing ?? <Icon name="chevron-right" size={16} color="var(--text-primary)" />}
    </button>
  )
}
