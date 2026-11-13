import { PillButton } from "./PillButton"

export interface SectionHeaderProps {
  title: string
  /** A "View all" pill at the end. */
  action?: { label: string; onClick: () => void }
  /** Default "h2". */
  as?: "h2" | "h3"
}

/** A section's heading over its content, with an optional pill at the end. */
export function SectionHeader({ title, action, as: Heading = "h2" }: SectionHeaderProps) {
  return (
    <div className="zkm-section-header">
      <Heading className="zkm-section-header__title">{title}</Heading>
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
