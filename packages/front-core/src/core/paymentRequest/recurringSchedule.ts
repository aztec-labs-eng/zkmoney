/**
 * When each period of a recurring request falls due. Payer and payee both run this, so a period's
 * index (and so its request id) and due time agree on both sides. Months keep the start's day of
 * the month, clamped to the month's last day, and every date is UTC.
 */
import { RECURRING_REQUEST_MAX_PERIODS, type RecurringInterval } from "@obsidion/sdk"

const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000

export interface RecurringSchedule {
  interval: RecurringInterval
  startAt: number
  count?: number
  endsAt?: number
}

/** Due time of period `index` (0-based), ignoring the schedule's end. */
export function periodDueAt(
  schedule: Pick<RecurringSchedule, "interval" | "startAt">,
  index: number,
): number {
  const { interval, startAt } = schedule
  if (interval.unit === "week") return startAt + index * interval.every * MS_PER_WEEK
  const start = new Date(startAt)
  const months = start.getUTCMonth() + index * interval.every
  const year = start.getUTCFullYear() + Math.floor(months / 12)
  const month = months % 12
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return Date.UTC(
    year,
    month,
    Math.min(start.getUTCDate(), lastDay),
    start.getUTCHours(),
    start.getUTCMinutes(),
    start.getUTCSeconds(),
    start.getUTCMilliseconds(),
  )
}

/** Number of periods the schedule holds at all; `Infinity` when it runs until cancelled. */
function scheduledPeriods(schedule: RecurringSchedule): number {
  return Math.min(schedule.count ?? Infinity, RECURRING_REQUEST_MAX_PERIODS)
}

function inSchedule(schedule: RecurringSchedule, index: number): boolean {
  if (index >= scheduledPeriods(schedule)) return false
  return schedule.endsAt === undefined || periodDueAt(schedule, index) <= schedule.endsAt
}

/** How many periods are due at `now`: periods `0 … n-1` are due. */
export function duePeriodCount(schedule: RecurringSchedule, now: number): number {
  let n = 0
  while (inSchedule(schedule, n) && periodDueAt(schedule, n) <= now) n += 1
  return n
}

/** Due time of the first period after `now`, or undefined when the schedule has ended. */
export function nextDueAt(schedule: RecurringSchedule, now: number): number | undefined {
  const next = duePeriodCount(schedule, now)
  return inSchedule(schedule, next) ? periodDueAt(schedule, next) : undefined
}

/** "Weekly", "Every 2 weeks", "Monthly", "Every 3 months". */
export function recurringIntervalLabel(interval: RecurringInterval): string {
  if (interval.every === 1) return interval.unit === "week" ? "Weekly" : "Monthly"
  return `Every ${interval.every} ${interval.unit}s`
}
