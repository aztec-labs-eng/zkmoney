import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface FeatureCardProps {
  title: string
  body?: string
  /** Under the text, such as a stack of network icons. */
  art?: ReactNode
  /** A small capsule under the text, such as "Create link". */
  action?: { label: string; onClick: () => void }
  /** Makes the whole card a button; ignored when `action` is set. */
  onClick?: () => void
  ariaLabel?: string
}

/** A page's lead card: title, body, then art or an action capsule. */
export function FeatureCard({ title, body, art, action, onClick, ariaLabel }: FeatureCardProps) {
  const content = (
    <>
      <span className="zkm-feature-card__text">
        <span className="zkm-feature-card__title">{title}</span>
        {body && <span className="zkm-feature-card__body">{body}</span>}
      </span>
      {art !== undefined && <span className="zkm-feature-card__art">{art}</span>}
      {action && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-shell-pill"
          onClick={action.onClick}
        >
          {action.label}
          <Icon name="arrow-right-s-line" size={12} />
        </button>
      )}
    </>
  )
  if (action || !onClick) {
    return <div className="zkm-feature-card">{content}</div>
  }
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable zkm-feature-card zkm-feature-card--button"
      aria-label={ariaLabel}
      onClick={onClick}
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
