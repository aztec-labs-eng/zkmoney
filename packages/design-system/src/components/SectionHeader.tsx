import type { ReactNode } from "react"
import { TextLink } from "./TextLink"

export interface SectionHeaderProps {
  title: string
  accessory?: ReactNode
  action?: { label: string; onClick: () => void }
  as?: "h2" | "h3"
  tone?: "default" | "muted"
}

export function SectionHeader({
  title,
  accessory,
  action,
  as: Heading = "h2",
  tone = "default",
}: SectionHeaderProps) {
  return (
    <div
      className={
        tone === "muted" ? "zkm-section-header zkm-section-header--muted" : "zkm-section-header"
      }
    >
      <div className="zkm-section-header__lead">
        <Heading className="zkm-section-header__title">{title}</Heading>
        {accessory}
      </div>
      {action && (
        <TextLink trailingIcon="chevron-right" onClick={action.onClick}>
          {action.label}
        </TextLink>
      )}
    </div>
  )
}
