export interface ChipButtonProps {
  label: string
  onClick?: () => void
  disabled?: boolean
  tone?: "neutral" | "accent"
}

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
