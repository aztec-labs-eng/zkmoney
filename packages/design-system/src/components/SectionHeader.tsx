import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface SectionHeaderProps {
  title: string
  /** Beside the title, such as a `SegmentedControl`. */
  accessory?: ReactNode
  /** A "View all" pill at the end. */
  action?: { label: string; onClick: () => void }
  /** Default "h2". */
  as?: "h2" | "h3"
}

/** A section's heading over its content, with an optional control beside it and a pill at the end. */
export function SectionHeader({
  title,
  accessory,
  action,
  as: Heading = "h2",
}: SectionHeaderProps) {
  return (
    <div className="zkm-section-header">
      <div className="zkm-section-header__lead">
        <Heading className="zkm-section-header__title">{title}</Heading>
        {accessory}
      </div>
      {action && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-shell-pill"
          onClick={action.onClick}
        >
          {action.label}
          <Icon name="arrow-right-s-line" size={12} />
        </button>
      )}
    </div>
  )
}
