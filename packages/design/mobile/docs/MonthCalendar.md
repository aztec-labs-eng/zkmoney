---
category: Navigation
---
A month of days to pick a range from, as the web's `MonthCalendar`. The range's ends sit on the action gradient, the days between them on the control fill, and days after `max` are dimmed and take no press. The arrows beside the month's name change the month, and the later one stops at `max`'s. Weeks start on Monday, from the left in every language.

A tap picks a day, and `nextRange` in `calendarRange.ts` gives the range after it. A finger that comes down on a day and slides picks every day up to the one it is over, earlier or later: `onSlide` gets the new range each time it reaches another day, with a light haptic. The range stops at the month's first and last days and at `max`, and a slide that starts on a dimmed day or outside the month picks nothing. While a finger slides, a sheet that holds the calendar neither scrolls nor closes. A finger that lifts without leaving its day, or that never goes 10 points from where it came down, is a tap.

The screen words the month, the weekdays and each day's VoiceOver name, such as "5 November 2026".
