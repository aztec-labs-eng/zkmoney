export type CalendarDay = string
export type CalendarMonth = string

export interface DateRange {
  from?: CalendarDay
  to?: CalendarDay
}

const DAY_MS = 86_400_000

function toUtc(day: CalendarDay): number {
  const [year, month, date] = day.split("-").map(Number)
  return Date.UTC(year, month - 1, date)
}

function fromUtc(ms: number): CalendarDay {
  return new Date(ms).toISOString().slice(0, 10)
}

export function addDays(day: CalendarDay, days: number): CalendarDay {
  return fromUtc(toUtc(day) + days * DAY_MS)
}

export function monthOfDay(day: CalendarDay): CalendarMonth {
  return day.slice(0, 7)
}

export function firstDayOfMonth(month: CalendarMonth): CalendarDay {
  return `${month}-01`
}

export function addMonths(month: CalendarMonth, months: number): CalendarMonth {
  const [year, index] = month.split("-").map(Number)
  return fromUtc(Date.UTC(year, index - 1 + months, 1)).slice(0, 7)
}

export function daysInMonth(month: CalendarMonth): number {
  const [year, index] = month.split("-").map(Number)
  return new Date(Date.UTC(year, index, 0)).getUTCDate()
}

export function addMonthsToDay(day: CalendarDay, months: number): CalendarDay {
  const month = addMonths(monthOfDay(day), months)
  const date = Math.min(Number(day.slice(8, 10)), daysInMonth(month))
  return `${month}-${String(date).padStart(2, "0")}`
}

export function isoWeekday(day: CalendarDay): number {
  return ((new Date(toUtc(day)).getUTCDay() + 6) % 7) + 1
}

export function compareDays(a: CalendarDay, b: CalendarDay): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function clampDay(day: CalendarDay, min?: CalendarDay, max?: CalendarDay): CalendarDay {
  if (min && day < min) return min
  if (max && day > max) return max
  return day
}

export function monthGrid(month: CalendarMonth, firstDayOfWeek = 1): (CalendarDay | null)[][] {
  const first = firstDayOfMonth(month)
  const lead = (isoWeekday(first) - firstDayOfWeek + 7) % 7
  const length = daysInMonth(month)
  const weeks: (CalendarDay | null)[][] = []
  for (let offset = -lead; offset < length; offset += 7) {
    weeks.push(
      Array.from({ length: 7 }, (_, column) => {
        const index = offset + column
        return index >= 0 && index < length ? addDays(first, index) : null
      }),
    )
  }
  return weeks
}

export function isInRange(day: CalendarDay, range: DateRange): boolean {
  if (!range.from) return false
  if (!range.to) return day === range.from
  return day >= range.from && day <= range.to
}

export function nextRange(range: DateRange, day: CalendarDay): DateRange {
  if (!range.from || range.to || day < range.from) return { from: day }
  return { from: range.from, to: day }
}
