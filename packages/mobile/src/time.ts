import { copy } from "./time.copy.ts"

const DAY_MS = 86_400_000

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate()

const two = (n: number) => String(n).padStart(2, "0")

/**
 * `Today`, `Yesterday`, else `05 March`, in the phone's time zone, as the web wallet dates a row.
 * A day from another year carries it, so no two days share a label.
 */
export function dayLabel(ms: number, now: number): string {
  const date = new Date(ms)
  const today = new Date(now)
  if (sameDay(date, today)) return copy.today
  if (sameDay(date, new Date(now - DAY_MS))) return copy.yesterday
  const day = `${two(date.getDate())} ${copy.months[date.getMonth()]}`
  return date.getFullYear() === today.getFullYear() ? day : `${day} ${date.getFullYear()}`
}

/** `Today, 09:05`: a row's date and its 24-hour time. */
export function rowTime(ms: number, now: number): string {
  const date = new Date(ms)
  return `${dayLabel(ms, now)}, ${two(date.getHours())}:${two(date.getMinutes())}`
}
