export interface ChipButtonProps {
  label: string
  /** Unset, it draws the same capsule inside a row that is itself the button, as a contact to add. */
  onClick?: () => void
  disabled?: boolean
}

/** A small capsule action at the end of a row or an input, as "Add". */
export function ChipButton({ label, onClick, disabled }: ChipButtonProps) {
  if (!onClick)
    return (
      <span className="zkm-chip-button" aria-hidden>
        {label}
      </span>
    )
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable zkm-chip-button"
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  )
}
