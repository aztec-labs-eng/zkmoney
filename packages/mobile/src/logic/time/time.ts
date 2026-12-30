import { copy } from "./time.copy.ts"

const DAY_MS = 86_400_000

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate()

const two = (n: number) => String(n).padStart(2, "0")

/** `1st`, `2nd`, `11th`, `21st`: a day of the month. */
const ordinal = (day: number) => {
  const last = day % 10
  return `${day}${copy.suffixes[(day >= 11 && day <= 13) || last > 3 ? 0 : last]}`
}

/**
 * `Today`, `Yesterday`, else `5th March`, in the phone's time zone.
 * A day from another year carries it, so no two days share a label.
 */
export function dayLabel(ms: number, now: number): string {
  const date = new Date(ms)
  const today = new Date(now)
  if (sameDay(date, today)) return copy.today
  if (sameDay(date, new Date(now - DAY_MS))) return copy.yesterday
  const day = `${ordinal(date.getDate())} ${copy.months[date.getMonth()]}`
  return date.getFullYear() === today.getFullYear() ? day : `${day} ${date.getFullYear()}`
}

/** `09:05`: the 24-hour time, as a chat bubble shows it. */
export function clock(ms: number): string {
  const date = new Date(ms)
  return `${two(date.getHours())}:${two(date.getMinutes())}`
}

/** `1:12`: how long a wait has run, in minutes and seconds, with hours in front past the first. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = two(seconds % 60)
  return hours ? `${hours}:${two(minutes)}:${rest}` : `${minutes}:${rest}`
}

/** `Today, 09:05`: a row's date and its 24-hour time. */
export function rowTime(ms: number, now: number): string {
  return `${dayLabel(ms, now)}, ${clock(ms)}`
}

/**
 * `Today, 09:05`, `Yesterday, 09:05`, else `5 Mar`: when a row that no day's label groups happened,
 * short enough to follow other words on its line. A day from another year carries it.
 */
export function rowDate(ms: number, now: number): string {
  const label = dayLabel(ms, now)
  if (label === copy.today || label === copy.yesterday) return rowTime(ms, now)
  const date = new Date(ms)
  const day = `${date.getDate()} ${copy.months[date.getMonth()]!.slice(0, 3)}`
  return date.getFullYear() === new Date(now).getFullYear() ? day : `${day} ${date.getFullYear()}`
}
