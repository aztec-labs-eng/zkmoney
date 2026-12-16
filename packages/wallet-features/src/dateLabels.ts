import copy from "./dateLabels.copy"

/**
 * Noon of `now`'s local day. Narrowed through it, the Page's wall clock changes only when the day
 * turns, so a view that shows only dates renders again only then.
 */
export function localDay(now: number): number {
  return new Date(now).setHours(12, 0, 0, 0)
}

/**
 * Day and time labels for activity rows and chat separators, in the device's time zone. `now` is
 * any moment of the day that reads as today.
 */
export function formatDateLabel(timestamp: number, now: number): string {
  const date = new Date(timestamp)
  const today = new Date(now)
  if (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  ) {
    return copy.today
  }
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000)
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return copy.yesterday
  }
  const day = date.getDate().toString().padStart(2, "0")
  const month = date.toLocaleString("en-US", { month: "long" })
  return `${day} ${month}`
}

/**
 * `Today, 16:34` or `Yesterday, 09:12`, and an older day as `12 Dec 2026`, for a short list that is
 * not grouped by day.
 */
export function rowDateLabel(timestamp: number, now: number): string {
  const day = formatDateLabel(timestamp, now)
  if (day === copy.today || day === copy.yesterday) return `${day}, ${formatTimeLabel(timestamp)}`
  const date = new Date(timestamp)
  const month = date.toLocaleString("en-US", { month: "short" })
  return `${date.getDate()} ${month} ${date.getFullYear()}`
}

export function formatTimeLabel(timestamp: number): string {
  const date = new Date(timestamp)
  const hh = date.getHours().toString().padStart(2, "0")
  const mm = date.getMinutes().toString().padStart(2, "0")
  return `${hh}:${mm}`
}
