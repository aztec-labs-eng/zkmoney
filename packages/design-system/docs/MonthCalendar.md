---
category: Navigation
---

A month of days to pick a date range from, as the Custom range step of the Activity filters. It
shows a month title between previous and next chevrons, a weekday row, and seven equal columns that
fill the width, so it fits a 298px popover body and a 362px phone sheet. Days in the range sit on a
neutral capsule, the range's ends on the brand gradient, and days outside `min`/`max` are dimmed and
cannot be picked.

Days are ISO `YYYY-MM-DD` strings (`CalendarDay`) and the month is `YYYY-MM`, so no time zone can
shift a day; the caller passes `today`. Pick the next range with `nextRange(range, day)`, and use
the other helpers in `calendarRange` (`addDays`, `addMonths`, `monthGrid`, `clampDay`) for day
arithmetic.

The month title, weekday letters and each day's accessible name ("Friday 13 November 2026") come
from `Intl.DateTimeFormat` in `locale`, the user's locale when omitted, and the week starts on the
locale's first day, Monday where the browser cannot say. The DS holds no copy: pass `ariaLabel`,
`previousMonthLabel` and `nextMonthLabel`.

It is a `grid` named by the month, with a column header per weekday and `aria-selected` on every day
in the range. One day takes Tab; the arrow keys move by day and week, Home and End to the ends of
the week, and Page Up and Page Down by a month, each calling `onMonthChange` when focus leaves the
month and staying inside `min`/`max`. Enter or Space picks the focused day.
