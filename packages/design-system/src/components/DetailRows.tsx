import type { ReactNode } from "react"

export interface DetailRow {
  label: string
  value: ReactNode
  trailing?: ReactNode
}

export function DetailRows({ rows }: { rows: readonly DetailRow[] }) {
  return (
    <div className="zkm-detail-rows">
      {rows.map(({ label, value, trailing }) => (
        <div key={label} className="zkm-detail-rows__row">
          <span className="zkm-detail-rows__text">
            <span className="zkm-detail-rows__label">{label}</span>
            <span className="zkm-detail-rows__value">{value}</span>
          </span>
          {trailing}
        </div>
      ))}
    </div>
  )
}
