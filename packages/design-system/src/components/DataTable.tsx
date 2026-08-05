import type { ReactNode } from "react"

export interface DataTableColumn<Row> {
  key: string
  header: ReactNode
  /** CSS width, e.g. "120px" or "1fr" (unset columns share the remainder). */
  width?: string
  align?: "left" | "right"
  render: (row: Row) => ReactNode
}

export interface DataTableProps<Row> {
  columns: DataTableColumn<Row>[]
  rows: Row[]
  rowKey: (row: Row) => string
  onRowClick?: (row: Row) => void
  selectedKey?: string
  /** Rendered in place of the body when `rows` is empty (e.g. an EmptyState). */
  empty?: ReactNode
}

/**
 * Plain desktop data table: muted header, hairline row dividers, optional row
 * click with hover/selected states. No sorting or pagination; keep those in
 * the caller.
 */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  onRowClick,
  selectedKey,
  empty,
}: DataTableProps<Row>) {
  return (
    <table
      className={["zkm-table", onRowClick && "zkm-table--clickable"].filter(Boolean).join(" ")}
    >
      <colgroup>
        {columns.map((col) => (
          <col key={col.key} style={col.width ? { width: col.width } : undefined} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {columns.map((col) => (
            <th key={col.key} className="zkm-table__th" style={{ textAlign: col.align ?? "left" }}>
              {col.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 && empty !== undefined ? (
          <tr>
            <td className="zkm-table__empty" colSpan={columns.length}>
              {empty}
            </td>
          </tr>
        ) : (
          rows.map((row) => {
            const key = rowKey(row)
            return (
              <tr
                key={key}
                className={["zkm-table__row", key === selectedKey && "zkm-table__row--selected"]
                  .filter(Boolean)
                  .join(" ")}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className="zkm-table__td"
                    style={{ textAlign: col.align ?? "left" }}
                  >
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            )
          })
        )}
      </tbody>
    </table>
  )
}
