import { Icon } from "./Icon"

export interface EmptyStateProps {
  /** Glyph in the disc above the copy. Leave it out for a plain placeholder block with no disc. */
  icon?: string
  /** Bold line under the disc. Leave it out for a one-line placeholder that shows only `body`. */
  title?: string
  body?: string
}

/** A dashed placeholder where a list has nothing to show yet: a glyph disc over a title and body. */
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
