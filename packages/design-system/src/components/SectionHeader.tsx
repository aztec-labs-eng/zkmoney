import type { ReactNode } from "react"
import { PillButton } from "./PillButton"

export interface SectionHeaderProps {
  title: string
  /** Beside the title, such as a `SegmentedControl`. */
  accessory?: ReactNode
  /** A "View all" pill at the end. */
  action?: { label: string; onClick: () => void }
  /** Default "h2". */
  as?: "h2" | "h3"
  /** "muted" sets a smaller title in the secondary color, as a group label. */
  tone?: "default" | "muted"
}

/** A section's heading over its content, with an optional control beside it and a pill at the end. */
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
        <PillButton
          label={action.label}
          trailingIcon="arrow-right-s-line"
          onClick={action.onClick}
        />
      )}
    </div>
  )
}
