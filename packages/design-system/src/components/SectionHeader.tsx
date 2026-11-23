import type { ReactNode } from "react"
import { Icon } from "./Icon"
import { PillButton } from "./PillButton"

export interface SectionHeaderProps {
  title: string
  /** Beside the title, such as a `SegmentedControl`. */
  accessory?: ReactNode
  /** A "View all" at the end: a pill by default, or an underlined text link with `style: "link"`. */
  action?: { label: string; onClick: () => void; style?: "pill" | "link" }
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
      {action?.style === "link" ? (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-hover zkm-section-header__link"
          onClick={action.onClick}
        >
          {action.label}
          <Icon name="arrow-right-s-line" size={16} />
        </button>
      ) : (
        action && (
          <PillButton
            label={action.label}
            trailingIcon="arrow-right-s-line"
            onClick={action.onClick}
          />
        )
      )}
    </div>
  )
}
