import copy from "./dateLabels.copy"

/**
 * Noon of `now`'s local day. Narrowed through it, the Page's wall clock changes only when the day
 * turns, so a view that shows only dates renders again only then.
 */
export function localDay(now: number): number {
  return new Date(now).setHours(12, 0, 0, 0)
}

/** Calendar days from `timestamp`'s local day to `now`'s: 0 for today, 1 for yesterday. */
export function dayOffset(timestamp: number, now: number): number {
  return Math.round((localDay(now) - localDay(timestamp)) / 86_400_000)
}

/**
 * Day and time labels for activity rows and chat separators, in the device's time zone. `now` is
 * any moment of the day that reads as today.
 */
export function formatDateLabel(timestamp: number, now: number): string {
  const offset = dayOffset(timestamp, now)
  if (offset === 0) return copy.today
  if (offset === 1) return copy.yesterday
  const date = new Date(timestamp)
  const day = date.getDate().toString().padStart(2, "0")
  const month = date.toLocaleString("en-US", { month: "long" })
  return `${day} ${month}`
}

/**
 * `Today, 16:34` or `Yesterday, 09:12`, and an older day as `12 Dec 2026`, for a short list that is
 * not grouped by day.
 */
export function rowDateLabel(timestamp: number, now: number): string {
  const offset = dayOffset(timestamp, now)
  if (offset === 0 || offset === 1)
    return `${offset === 0 ? copy.today : copy.yesterday}, ${formatTimeLabel(timestamp)}`
  const date = new Date(timestamp)
  const month = date.toLocaleString("en-US", { month: "short" })
  return `${date.getDate()} ${month} ${date.getFullYear()}`
}

/** A calendar date such as `2026-10-21` as `21 Oct 2026`, the same in every time zone. */
export function calendarDateLabel(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`)
  const month = date.toLocaleString("en-US", { month: "short", timeZone: "UTC" })
  return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()}`
}

export function formatTimeLabel(timestamp: number): string {
  const date = new Date(timestamp)
  const hh = date.getHours().toString().padStart(2, "0")
  const mm = date.getMinutes().toString().padStart(2, "0")
  return `${hh}:${mm}`
}
