---
title: DataTable
category: Rows & Lists
---
Plain desktop data table: a muted 12px header row, hairline row dividers, and cells that truncate
with ellipsis. Columns are declared as objects with a `render` function, an optional CSS `width`
(unset columns share the remainder; the table is `table-layout: fixed`) and `align: "right"` for
amounts. Cells accept any node, so `StatusPill`, `StatusBadge`, or chips compose directly.

Pass `onRowClick` to make rows hoverable and clickable, with `selectedKey` painting the selected
row. When `rows` is empty the `empty` node replaces the body (an `EmptyState` fits well).
Deliberately dumb: no sorting, no pagination, no virtualization; keep those in the caller. For
phone-width row lists prefer `GlassRowCard` + `ListRow`.
