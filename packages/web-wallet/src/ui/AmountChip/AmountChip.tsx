import type { ReactNode } from "react"

/** One flat amount chip in a `zkm-amount-chips` row, pressed while `selected`. */
export function AmountChip({
  selected,
  onClick,
  children,
}: {
  selected: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-amount-chip zkm-pressable zkm-amount-chip--flat",
        selected ? "zkm-amount-chip--selected" : "",
      ].join(" ")}
      aria-pressed={selected}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
