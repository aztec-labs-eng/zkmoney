export interface ChipButtonProps {
  label: string
  /** Unset, it draws the same capsule inside a row that is itself the button, as a contact to add. */
  onClick?: () => void
  disabled?: boolean
  /** "accent" tints it indigo, as the action that fills in what is left. */
  tone?: "neutral" | "accent"
}

/** A small capsule action at the end of a row or an input, as "Add". */
export function ChipButton({ label, onClick, disabled, tone = "neutral" }: ChipButtonProps) {
  const toneClass = tone === "accent" ? " zkm-chip-button--accent" : ""
  if (!onClick)
    return (
      <span className={`zkm-chip-button${toneClass}`} aria-hidden>
        {label}
      </span>
    )
  return (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable zkm-chip-button${toneClass}`}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  )
}
