import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface FeatureCardProps {
  title: string
  body?: string
  icon?: string
  art?: ReactNode
  action?: { label: string; onClick: () => void }
  onClick?: () => void
  ariaLabel?: string
}

export function FeatureCard({
  title,
  body,
  icon,
  art,
  action,
  onClick,
  ariaLabel,
}: FeatureCardProps) {
  const press = action?.onClick ?? onClick
  const content = (
    <>
      {icon && (
        <span className="zkm-feature-card__tile zkm-on-brand">
          <Icon name={icon} size={24} color="var(--ink)" />
        </span>
      )}
      <span className="zkm-feature-card__text">
        <span className="zkm-feature-card__title">{title}</span>
        {body && <span className="zkm-feature-card__body">{body}</span>}
      </span>
      {art !== undefined && <span className="zkm-feature-card__art">{art}</span>}
      {action && (
        <span className="zkm-shell-pill">
          {action.label}
          <Icon name="chevron-right" size={12} />
        </span>
      )}
      {icon && press && (
        <Icon name="chevron-right" size={16} className="zkm-feature-card__chevron" />
      )}
    </>
  )
  const className = ["zkm-feature-card", icon && "zkm-feature-card--icon"].filter(Boolean).join(" ")
  if (!press) {
    return <div className={className}>{content}</div>
  }
  return (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable ${className} zkm-feature-card--button`}
      aria-label={ariaLabel}
      onClick={press}
    >
      {content}
    </button>
  )
}

export interface FeatureCardRowProps {
  children: ReactNode
}

export function FeatureCardRow({ children }: FeatureCardRowProps) {
  return <div className="zkm-feature-card-row">{children}</div>
}
