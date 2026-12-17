import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface ComingSoonCardProps {
  /** Glyph in the brand-gradient circle. */
  icon: string
  /** In the circle's place, such as a `MarkStack` of what is held and what is coming. */
  art?: ReactNode
  title: string
  body?: string
  /** Under the body, such as a "Notify me" button. */
  action?: ReactNode
}

/** Stands in for a section that is not open yet. */
export function ComingSoonCard({ icon, art, title, body, action }: ComingSoonCardProps) {
  return (
    <section className="zkm-coming-soon-card">
      {art ?? (
        <span className="zkm-coming-soon-card__icon">
          <Icon name={icon} size={28} />
        </span>
      )}
      <h2 className="zkm-coming-soon-card__title">{title}</h2>
      {body && <p className="zkm-coming-soon-card__body">{body}</p>}
      {action}
    </section>
  )
}
