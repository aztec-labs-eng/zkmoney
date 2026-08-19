/** Date-group headers for the Activity lists. Kept UI-free so vitest covers it. */

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

/**
 * "Today" / "Yesterday", then "12 September" within the current year and
 * "12 September 2025" beyond it — same day-month style as the card timestamps.
 */
export function dayLabel(ts: number, now: number = Date.now()): string {
  const date = new Date(ts)
  const today = new Date(now)
  if (sameDay(date, today)) return "Today"
  if (sameDay(date, new Date(now - 24 * 60 * 60 * 1000))) return "Yesterday"
  const day = date.getDate().toString().padStart(2, "0")
  const month = date.toLocaleString("en-US", { month: "long" })
  return date.getFullYear() === today.getFullYear()
    ? `${day} ${month}`
    : `${day} ${month} ${date.getFullYear()}`
}

export interface DayGroup<T> {
  label: string
  entries: T[]
}

/** Buckets a newest-first list under date headers, preserving order. */
export function groupByDay<T extends { ts: number }>(
  entries: readonly T[],
  now: number = Date.now(),
): DayGroup<T>[] {
  const groups: DayGroup<T>[] = []
  for (const entry of entries) {
    const label = dayLabel(entry.ts, now)
    const last = groups[groups.length - 1]
    if (last && last.label === label) last.entries.push(entry)
    else groups.push({ label, entries: [entry] })
  }
  return groups
}
