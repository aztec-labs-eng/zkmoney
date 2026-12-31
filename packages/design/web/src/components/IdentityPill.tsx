import type { ReactNode } from "react"

export interface IdentityPillProps {
  /** Such as a `ContactAvatar` at 36px. */
  avatar: ReactNode
  name: string
  /** A small chip beside the name, such as "zk.money friend". */
  badge?: string
  /** Under the name, such as "alex.zk.money" or a shortened address. */
  subtitle?: string
}

/** Who a page is about, in a capsule: avatar, name with a kind chip, and a second line. */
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
