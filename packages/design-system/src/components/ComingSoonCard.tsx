import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface ComingSoonCardProps {
  icon: string
  art?: ReactNode
  title: string
  body?: string
  action?: ReactNode
  plain?: boolean
}

export function ComingSoonCard({ icon, art, title, body, action, plain }: ComingSoonCardProps) {
  return (
    <section
      className={
        plain ? "zkm-coming-soon-card zkm-coming-soon-card--plain" : "zkm-coming-soon-card"
      }
    >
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
