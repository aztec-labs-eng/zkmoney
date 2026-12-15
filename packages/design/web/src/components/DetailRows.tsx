import type { ReactNode } from "react"

export interface DetailRow {
  label: string
  value: ReactNode
  /** At the row's end, as a copy button. */
  trailing?: ReactNode
}

/** Details to read off or copy, as a bank account's: each label over its value, lined, in a card. */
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
