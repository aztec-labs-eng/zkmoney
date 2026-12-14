import type { ReactNode } from "react"

export interface RowGroupProps {
  /** Status rows, such as `ActivityFeedRow`s, and any entry row that lists with them. */
  children: ReactNode
  ariaLabel?: string
  className?: string
}

/**
 * Status rows in one card (Paper p-D-0 224A-4): the card fill, 16px corners and sides, each row 12px
 * over and under, a hairline between rows. The rows take no pointer fill; only their buttons do.
 */
export function RowGroup({ children, ariaLabel, className }: RowGroupProps) {
  return (
    <div className={["zkm-row-group", className].filter(Boolean).join(" ")} aria-label={ariaLabel}>
      {children}
    </div>
  )
}
