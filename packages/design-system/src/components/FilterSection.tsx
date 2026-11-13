import { useId, type ReactNode } from "react"

export interface FilterSectionProps {
  label: string
  /** Usually a `FilterChips` without its own `ariaLabel`, then any nested sections. */
  children: ReactNode
  /** Indented behind a thin rule, as Vault under Account. */
  nested?: boolean
}

/** A labeled group of filter controls in a `FilterPanel`. */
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
