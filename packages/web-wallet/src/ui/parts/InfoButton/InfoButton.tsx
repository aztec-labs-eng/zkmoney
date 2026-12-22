import { Icon } from "@obsidion/web-ds"
import type { IconName } from "@obsidion/web-ds"
import styles from "./InfoButton.module.css"

export function InfoButton({
  label,
  onClick,
  testId = "about-limits-link",
  icon = "info-circle",
  className,
  describedBy,
  outline = false,
}: {
  label: string
  onClick?: () => void
  testId?: string
  icon?: IconName
  className?: string
  describedBy?: string
  outline?: boolean
}) {
  return (
    <button
      type="button"
      className={["zkm-btn-reset", styles.button, outline && styles.outline, className]
        .filter(Boolean)
        .join(" ")}
      aria-label={label}
      aria-describedby={describedBy}
      data-testid={testId}
      onClick={onClick}
    >
      <Icon name={outline ? "information-line" : icon} />
    </button>
  )
}
