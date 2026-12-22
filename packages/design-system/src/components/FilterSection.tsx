import { useId, type ReactNode } from "react"

export interface FilterSectionProps {
  label: string
  children: ReactNode
  nested?: boolean
}

export function FilterSection({ label, children, nested = false }: FilterSectionProps) {
  const labelId = useId()
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={`zkm-filter-section${nested ? " zkm-filter-section--nested" : ""}`}
    >
      <span id={labelId} className="zkm-filter-section__label">
        {label}
      </span>
      {children}
    </div>
  )
}
