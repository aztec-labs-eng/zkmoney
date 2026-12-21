import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface ComingSoonCardProps {
  /** Glyph in the brand-gradient circle. */
  icon: string
  title: string
  body?: string
  /** Under the body, such as a "Notify me" button. */
  action?: ReactNode
}

/** Stands in for a section that is not open yet. */
export function ComingSoonCard({ icon, title, body, action }: ComingSoonCardProps) {
  return (
    <section className="zkm-coming-soon-card">
      <span className="zkm-coming-soon-card__icon">
        <Icon name={icon} size={28} />
      </span>
      <h2 className="zkm-coming-soon-card__title">{title}</h2>
      {body && <p className="zkm-coming-soon-card__body">{body}</p>}
      {action}
    </section>
  )
}
