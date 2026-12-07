---
category: Navigation
---

A shell page's title row: an `<h1>` holding the 26px `title` and, beside it, an optional `currency`
in the secondary color, as "Portfolio USD". `hideBalance` adds a 20px eye button after the heading
(`eye-line` while amounts show, `eye-off` while hidden); it reports its state through
`aria-pressed`, so pass a `label` that names the action. `trailing` sits at the far end of the row.
The row is at least 40px tall, the height of a subpage's back button, so a page's content starts the
same distance under its title whether the page has a back button or not.

`back` puts a round back button before the title, for a page the user reached from another, as New
request: a `BackButton`, the same 40px ringed disc with a left arrow at every width, 16px before a
20px title (Figma 586:37217). Its `label` names the button. The back button, the title and
`trailing` share one vertical center; at or below `--breakpoint-compact` (960px) a subpage's
`trailing` takes its own line under the title, as Decline all under "Requests from non-contacts".

Use it once per page, as the first thing in the content column. A page reached from another takes
`SecondaryPage`, which draws this header with its `back`. Section titles under it use
`SectionHeader`.

`back.style = "link"` sets the way back as a 14px text link above the title, a chevron and the
`label` of the page it returns to, as "‹ Savings" over "Earnings calculator". Use it for a page
reached from one section page and read as part of it; the default round button suits a flow's step.
