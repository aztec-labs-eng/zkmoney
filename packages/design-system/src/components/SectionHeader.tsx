import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface SectionHeaderProps {
  title: string
  /** Beside the title, such as a `SegmentedControl`. */
  accessory?: ReactNode
  /** A "View all" at the end, as an underlined text link with a chevron. */
  action?: { label: string; onClick: () => void }
  /** Default "h2". */
  as?: "h2" | "h3"
  /** "muted" sets a smaller title in the secondary color, as a group label. */
  tone?: "default" | "muted"
}

/** A section's heading over its content, with an optional control beside it and a link at the end. */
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
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-hover zkm-section-header__link"
          onClick={action.onClick}
        >
          {action.label}
          <Icon name="arrow-right-s-line" size={16} />
        </button>
      )}
    </div>
  )
}
