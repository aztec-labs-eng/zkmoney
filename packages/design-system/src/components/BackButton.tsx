import { Icon } from "./Icon"

export interface BackButtonProps {
  /** For screen readers, such as "Back" or "Back to Requests". */
  label: string
  onClick: () => void
  testId?: string
}

/** The round back button before a page's title (Figma 586:37217, 2637:51110): a left arrow in a ringed disc. */
export function BackButton({ label, onClick, testId }: BackButtonProps) {
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable zkm-hover zkm-back-button"
      aria-label={label}
      onClick={onClick}
      data-testid={testId}
    >
      <Icon name="arrow-left" size={16} color="var(--text-primary)" />
    </button>
  )
}
