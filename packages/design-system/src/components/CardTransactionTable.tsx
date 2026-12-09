export interface CardTransactionTableRow {
  id: string
  cells: readonly [string, string, string]
  /** Signed amount; a "+" prefix renders green. */
  amount: string
}

export interface CardTransactionTableGroup {
  /** The group's caption, for example "Pending". */
  label: string
  /** The pending group's caption is orange, as held funds are. */
  tone?: "pending"
  rows: readonly CardTransactionTableRow[]
}

export interface CardTransactionTableProps {
  /** The column heads: three text columns, then the amount. */
  columns: readonly [string, string, string, string]
  groups: readonly CardTransactionTableGroup[]
  onRowClick?: (id: string) => void
  className?: string
}

/**
 * Proposed, for design review: the desktop table of card transactions, in captioned groups, with
 * three text columns and a right-aligned amount.
 */
export function CardTransactionTable({
  columns,
  groups,
  onRowClick,
  className,
}: CardTransactionTableProps) {
  return (
    <div className={["zkm-card-table", className].filter(Boolean).join(" ")} role="table">
      <div className="zkm-card-table__row zkm-card-table__head" role="row">
        {columns.map((column, i) => (
          <span
            key={column}
            role="columnheader"
            className={i === 3 ? "zkm-card-table__amount" : undefined}
          >
            {column}
          </span>
        ))}
      </div>
      {groups.map((group) => (
        <div key={group.label} role="rowgroup">
          <div
            className={[
              "zkm-card-table__group",
              group.tone === "pending" ? "zkm-card-table__group--pending" : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            {group.label}
          </div>
          {group.rows.map((row) => (
            <button
              key={row.id}
              type="button"
              role="row"
              className="zkm-btn-reset zkm-pressable zkm-card-table__row"
              onClick={onRowClick && (() => onRowClick(row.id))}
            >
              {row.cells.map((cell, i) => (
                <span key={i} role="cell">
                  {cell}
                </span>
              ))}
              <span
                role="cell"
                className="zkm-card-table__amount"
                style={
                  row.amount.trim().startsWith("+") ? { color: "var(--accent-green)" } : undefined
                }
              >
                {row.amount}
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}
