import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface FeatureCardProps {
  title: string
  body?: string
  /** A brand tile before the text, which lays the card out in one row, as "Report a bug". */
  icon?: string
  /** Under the text, such as a stack of network icons. */
  art?: ReactNode
  /** A small capsule under the text, such as "Create link". The whole card is its button. */
  action?: { label: string; onClick: () => void }
  /** Makes the whole card a button; ignored when `action` is set. */
  onClick?: () => void
  ariaLabel?: string
}

/** A page's lead card: title, body, then art or an action capsule. */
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
          <Icon name="arrow-right-s-line" size={12} />
        </span>
      )}
      {icon && press && (
        <Icon name="arrow-right-s-line" size={16} className="zkm-feature-card__chevron" />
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

/** Lays `FeatureCard`s out two-up, stacked on a phone. */
export function FeatureCardRow({ children }: FeatureCardRowProps) {
  return <div className="zkm-feature-card-row">{children}</div>
}
