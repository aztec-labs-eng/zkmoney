import type { ReactNode } from "react"

export interface RowGroupProps {
  /** Status rows, such as `ActivityFeedRow`s, and any entry row that lists with them. */
  children: ReactNode
  ariaLabel?: string
  className?: string
  testId?: string
}

/**
 * Status rows in one card (Paper p-D-0 224A-4): the card fill and 16px corners, each row 12px over
 * and under and 16px in, and a full-width hairline between rows.
 */
export function RowGroup({ children, ariaLabel, className, testId }: RowGroupProps) {
  return (
    <div
      className={["zkm-row-group", className].filter(Boolean).join(" ")}
      aria-label={ariaLabel}
      data-testid={testId}
    >
      {children}
    </div>
  )
}
