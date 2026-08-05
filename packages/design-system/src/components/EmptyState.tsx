import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface EmptyStateProps {
  icon?: string
  title: string
  body?: string
  action?: ReactNode
  /** Single-line inline variant for collapsed empty groups; ignores `body` and centers nothing. */
  compact?: boolean
  className?: string
}

/** Centered icon + title + body for empty lists; `compact` collapses to one muted line. */
export function EmptyState({
  icon = "search",
  title,
  body,
  action,
  compact = false,
  className,
}: EmptyStateProps) {
  if (compact) {
    return (
      <div className={["zkm-empty zkm-empty--compact", className].filter(Boolean).join(" ")}>
        <Icon name={icon} size={14} color="var(--text-secondary)" />
        <span className="zkm-empty__compact-title">{title}</span>
        {action}
      </div>
    )
  }
  return (
    <div className={["zkm-empty", className].filter(Boolean).join(" ")}>
      <span className="zkm-empty__icon">
        <Icon name={icon} size={26} color="var(--text-secondary)" />
      </span>
      <span className="zkm-empty__title">{title}</span>
      {body && <span className="zkm-empty__body">{body}</span>}
      {action && <div className="zkm-empty__action">{action}</div>}
    </div>
  )
}
