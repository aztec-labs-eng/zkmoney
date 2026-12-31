import { useEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent } from "react"
import {
  addDays,
  addMonths,
  addMonthsToDay,
  clampDay,
  firstDayOfMonth,
  isInRange,
  isoWeekday,
  monthGrid,
  monthOfDay,
} from "../calendarRange"
import type { CalendarDay, CalendarMonth, DateRange } from "../calendarRange"
import { Icon } from "./Icon"

export interface MonthCalendarProps {
  /** The month shown, as `YYYY-MM`. */
  month: CalendarMonth
  onMonthChange: (month: CalendarMonth) => void
  range: DateRange
  onSelect: (day: CalendarDay) => void
  /** Days before it are disabled. */
  min?: CalendarDay
  /** Days after it are disabled. */
  max?: CalendarDay
  /** Marked as the current date. */
  today?: CalendarDay
  /** BCP 47 tag; the user's locale when omitted. */
  locale?: string
  previousMonthLabel: string
  nextMonthLabel: string
  /** Names the calendar as a whole. */
  ariaLabel: string
}

type WeekInfoLocale = Intl.Locale & {
  getWeekInfo?: () => { firstDay: number }
  weekInfo?: { firstDay: number }
}

function firstDayOfWeek(locale?: string): number {
  try {
    const tag = new Intl.DateTimeFormat(locale).resolvedOptions().locale
    const info = new Intl.Locale(tag) as WeekInfoLocale
    return (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay ?? 1
  } catch {
    return 1
  }
}

function utcDate(day: CalendarDay): Date {
  return new Date(`${day}T00:00:00Z`)
}

const MOVES: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }

/** A month of days to pick a date range from, with the range's ends in the brand gradient. */
export function MonthCalendar({
  month,
  onMonthChange,
  range,
  onSelect,
  min,
  max,
  today,
  locale,
  previousMonthLabel,
  nextMonthLabel,
  ariaLabel,
}: MonthCalendarProps) {
  const [focusDay, setFocusDay] = useState<CalendarDay>()
  const pendingFocus = useRef(false)
  const gridRef = useRef<HTMLDivElement>(null)

  const { title, weekStart, weekdays, dayName } = useMemo(() => {
    const weekStart = firstDayOfWeek(locale)
    const utc = { timeZone: "UTC" } as const
    const narrow = new Intl.DateTimeFormat(locale, { ...utc, weekday: "narrow" })
    const long = new Intl.DateTimeFormat(locale, { ...utc, weekday: "long" })
    const full = new Intl.DateTimeFormat(locale, { ...utc, dateStyle: "full" })
    const weekdays = Array.from({ length: 7 }, (_, column) => {
      const date = utcDate(`2024-01-0${((weekStart - 1 + column) % 7) + 1}`)
      return { narrow: narrow.format(date), long: long.format(date) }
    })
    const title = new Intl.DateTimeFormat(locale, { ...utc, month: "long", year: "numeric" })
    return {
      weekStart,
      weekdays,
      title: title.format(utcDate(firstDayOfMonth(month))),
      dayName: (day: CalendarDay) => full.format(utcDate(day)),
    }
  }, [locale, month])

  const inMonth = (day?: CalendarDay) => (day && monthOfDay(day) === month ? day : undefined)
  const candidate =
    inMonth(focusDay) ??
    inMonth(range.to) ??
    inMonth(range.from) ??
    inMonth(today) ??
    firstDayOfMonth(month)
  const focus = inMonth(clampDay(candidate, min, max)) ?? candidate

  useEffect(() => {
    if (!pendingFocus.current) return
    pendingFocus.current = false
    gridRef.current?.querySelector<HTMLElement>(`[data-day="${focus}"]`)?.focus()
  }, [focus])

  const isDisabled = (day: CalendarDay) => (!!min && day < min) || (!!max && day > max)

  const moveFocus = (target: CalendarDay) => {
    const day = clampDay(target, min, max)
    if (day === focus) return
    setFocusDay(day)
    pendingFocus.current = true
    if (monthOfDay(day) !== month) onMonthChange(monthOfDay(day))
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const fromStart = (isoWeekday(focus) - weekStart + 7) % 7
    const targets: Record<string, () => CalendarDay> = {
      Home: () => addDays(focus, -fromStart),
      End: () => addDays(focus, 6 - fromStart),
      PageUp: () => addMonthsToDay(focus, -1),
      PageDown: () => addMonthsToDay(focus, 1),
    }
    const target = event.key in MOVES ? addDays(focus, MOVES[event.key]) : targets[event.key]?.()
    if (!target) return
    event.preventDefault()
    moveFocus(target)
  }

  const previousDisabled = !!min && month <= monthOfDay(min)
  const nextDisabled = !!max && month >= monthOfDay(max)

  return (
    <div className="zkm-calendar" role="group" aria-label={ariaLabel}>
      <div className="zkm-calendar__header">
        <button
          type="button"
          className="zkm-btn-reset zkm-calendar__nav"
          aria-label={previousMonthLabel}
          disabled={previousDisabled}
          onClick={() => onMonthChange(addMonths(month, -1))}
        >
          <Icon name="chevron-left" size={16} />
        </button>
        <span className="zkm-calendar__title" aria-live="polite">
          {title}
        </span>
        <button
          type="button"
          className="zkm-btn-reset zkm-calendar__nav"
          aria-label={nextMonthLabel}
          disabled={nextDisabled}
          onClick={() => onMonthChange(addMonths(month, 1))}
        >
          <Icon name="chevron-left" size={16} className="zkm-calendar__next-glyph" />
        </button>
      </div>
      <div
        ref={gridRef}
        className="zkm-calendar__grid"
        role="grid"
        aria-label={title}
        onKeyDown={onKeyDown}
      >
        <div className="zkm-calendar__row" role="row">
          {weekdays.map((weekday) => (
            <div
              key={weekday.long}
              className="zkm-calendar__weekday"
              role="columnheader"
              aria-label={weekday.long}
            >
              {weekday.narrow}
            </div>
          ))}
        </div>
        {monthGrid(month, weekStart).map((week, row) => (
          <div key={row} className="zkm-calendar__row" role="row">
            {week.map((day, column) => {
              if (!day) return <div key={column} className="zkm-calendar__cell" role="gridcell" />
              const disabled = isDisabled(day)
              const end = day === range.from || day === range.to
              return (
                <div
                  key={day}
                  className="zkm-calendar__cell"
                  role="gridcell"
                  aria-selected={isInRange(day, range)}
                >
                  <button
                    type="button"
                    data-day={day}
                    className={`zkm-btn-reset zkm-calendar__day${
                      end ? " zkm-calendar__day--end" : ""
                    }`}
                    tabIndex={day === focus ? 0 : -1}
                    aria-label={dayName(day)}
                    aria-disabled={disabled || undefined}
                    aria-current={day === today ? "date" : undefined}
                    onFocus={() => setFocusDay(day)}
                    onClick={() => {
                      if (!disabled) onSelect(day)
                    }}
                  >
                    {Number(day.slice(8))}
                  </button>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
