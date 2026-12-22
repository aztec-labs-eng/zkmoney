import type { ReactNode } from "react"

export interface IdentityPillProps {
  avatar: ReactNode
  name: string
  badge?: string
  subtitle?: string
}

export function IdentityPill({ avatar, name, badge, subtitle }: IdentityPillProps) {
  return (
    <span className="zkm-identity-pill">
      {avatar}
      <span className="zkm-identity-pill__text">
        <span className="zkm-identity-pill__head">
          <span className="zkm-identity-pill__name">{name}</span>
          {badge && <span className="zkm-identity-pill__badge">{badge}</span>}
        </span>
        {subtitle && <span className="zkm-identity-pill__subtitle">{subtitle}</span>}
      </span>
    </span>
  )
}
