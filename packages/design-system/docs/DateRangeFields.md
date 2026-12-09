---
category: Navigation
---

The From and To boxes above a `MonthCalendar`, side by side in two equal columns. Each shows a small
label over the caller's formatted date, or nothing yet, and the `active` end, the one the next pick
sets, has the stronger `--border-active` outline.

With `onActivate` each box is a toggle button with `aria-pressed` on the active end, so a person can
choose which end to set; without it the boxes are static and the active one carries `aria-current`.
