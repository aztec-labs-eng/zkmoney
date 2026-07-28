import { Card, Icon, type IconName } from "@obsidion/web-ds"

export interface StepCardProps {
  icon: IconName
  title: string
  body: string
}

/** One of the three "how to jump the queue" cards under the hero. */
export function StepCard({ icon, title, body }: StepCardProps) {
  return (
    <Card radius={12} padding={32} className="lc-step">
      <span className="lc-step__icon">
        <Icon name={icon} size={18} />
      </span>
      <h2 className="lc-step__title zkm-type-card-title">{title}</h2>
      <p className="lc-step__body zkm-type-body">{body}</p>
    </Card>
  )
}
