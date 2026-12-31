/**
 * The calendar's day math: web-ds's `calendarRange.ts`, whose own copy web-ds keeps until launch as
 * it does the rest of the design (internal-docs/conventions/design-core.md). `calendarRange.test.ts`
 * holds the two to the same answers.
 */

/** A calendar day as ISO `YYYY-MM-DD`, free of any time zone. */
export type CalendarDay = string
/** A calendar month as ISO `YYYY-MM`. */
export type CalendarMonth = string

export interface DateRange {
  from?: CalendarDay
  to?: CalendarDay
}

const two = (n: number) => String(n).padStart(2, "0")

const parts = (month: CalendarMonth) => ({
  year: Number(month.slice(0, 4)),
  index: Number(month.slice(5, 7)) - 1,
})

export const monthOfDay = (day: CalendarDay): CalendarMonth => day.slice(0, 7)

export function addMonths(month: CalendarMonth, months: number): CalendarMonth {
  const { year, index } = parts(month)
  const date = new Date(Date.UTC(year, index + months, 1))
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}`
}

/**
 * The month's weeks from Monday, each seven days long, with `null` for the days of the months beside
 * it.
 */
export function monthGrid(month: CalendarMonth): (CalendarDay | null)[][] {
  const { year, index } = parts(month)
  const lead = (new Date(Date.UTC(year, index, 1)).getUTCDay() + 6) % 7
  const length = new Date(Date.UTC(year, index + 1, 0)).getUTCDate()
  return Array.from({ length: Math.ceil((lead + length) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, column) => {
      const day = week * 7 + column - lead + 1
      return day >= 1 && day <= length ? `${month}-${two(day)}` : null
    }),
  )
}

export function isInRange(day: CalendarDay, { from, to }: DateRange): boolean {
  if (!from) return false
  return day >= from && day <= (to ?? from)
}

/** The range after picking `day`: it completes an open range, or starts a new one. */
export function nextRange({ from, to }: DateRange, day: CalendarDay): DateRange {
  return !from || to || day < from ? { from: day } : { from, to: day }
}
