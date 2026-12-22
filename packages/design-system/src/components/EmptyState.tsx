import { Icon } from "./Icon"

export interface EmptyStateProps {
  icon?: string
  title?: string
  body?: string
}

export function EmptyState({ icon, title, body }: EmptyStateProps) {
  return (
    <div className="zkm-empty-state">
      <svg className="zkm-empty-state__outline" aria-hidden>
        <rect width="100%" height="100%" rx="15.5" />
      </svg>
      {icon && (
        <span className="zkm-empty-state__icon">
          <Icon name={icon} size={24} />
        </span>
      )}
      {title && <p className="zkm-empty-state__title">{title}</p>}
      {body && <p className="zkm-empty-state__body">{body}</p>}
    </div>
  )
}
