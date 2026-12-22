import type { CSSProperties, ReactNode } from "react"

export interface GradientHeroCardProps {
  avatar?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  footer?: ReactNode
  className?: string
  style?: CSSProperties
}

export function GradientHeroCard({
  avatar,
  title,
  subtitle,
  footer,
  className,
  style,
}: GradientHeroCardProps) {
  return (
    <div className={["zkm-hero-card", className].filter(Boolean).join(" ")} style={style}>
      <div className="zkm-hero-card__body">
        {avatar}
        <div className="zkm-hero-card__title">{title}</div>
        {subtitle && <div className="zkm-hero-card__subtitle">{subtitle}</div>}
      </div>
      {footer && <div className="zkm-hero-card__footer">{footer}</div>}
    </div>
  )
}
