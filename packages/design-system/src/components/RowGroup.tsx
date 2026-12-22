import type { ReactNode } from "react"

export interface RowGroupProps {
  children: ReactNode
  ariaLabel?: string
  className?: string
  testId?: string
}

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
