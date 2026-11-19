import type { ReactNode } from "react"

export interface TokenChipProps {
  /** The token's 20px icon. */
  icon: ReactNode
  /** The network's mark over the icon's lower right corner, about 10px. */
  badge?: ReactNode
  /** As "DAI on Ethereum". */
  label: string
  /** Makes the chip a button, as one that opens the network and token picker. */
  onClick?: () => void
  /** The button's accessible name, when it says more than the label. */
  ariaLabel?: string
  ariaHasPopup?: "dialog" | "menu" | "listbox"
  testId?: string
}

/** The token a step works on and the network it is on, as a small capsule over the step. */
export function TokenChip({
  icon,
  badge,
  label,
  onClick,
  ariaLabel,
  ariaHasPopup,
  testId,
}: TokenChipProps) {
  const body = (
    <>
      <span className="zkm-token-chip__icon">
        {icon}
        {badge && <span className="zkm-token-chip__badge">{badge}</span>}
      </span>
      <span className="zkm-token-chip__label">{label}</span>
    </>
  )
  if (!onClick)
    return (
      <span className="zkm-token-chip" data-testid={testId}>
        {body}
      </span>
    )
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable zkm-token-chip zkm-token-chip--button"
      data-testid={testId}
      aria-label={ariaLabel}
      aria-haspopup={ariaHasPopup}
      onClick={onClick}
    >
      {body}
    </button>
  )
}
