import { Icon } from "./Icon"

export interface SectionHeaderProps {
  title: string
  /** A "View all" pill at the end. */
  action?: { label: string; onClick: () => void }
  /** Default "h2". */
  as?: "h2" | "h3"
  /** "muted" sets a smaller title in the secondary color, as a group label. */
  tone?: "default" | "muted"
}

/** A section's heading over its content, with an optional pill at the end. */
export function SectionHeader({
  title,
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
      <Heading className="zkm-section-header__title">{title}</Heading>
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
