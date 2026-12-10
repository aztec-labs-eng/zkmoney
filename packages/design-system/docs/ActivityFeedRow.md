---
category: Rows & Lists
---

One entry of the Activity feed: a 40px tile, a title that names the other side ("@cyphergirl",
"Paylink", "Ethereum", "USDS vault") over a line with the state or address and the time ("Sending…",
"0x8d2F…41c9 · 10:12"), and the amount at the end.

The tile is the `icon` glyph in the primary text color on a neutral disc (`--activity-tile`), as
Paper's activity rows draw it (p-L-0/17XV-1, 1L6B-1): the glyph names what happened and the badge
names its state, so the disc carries no color of its own. The row sits on `--surface-activity-row`
inside a 1px `--border-activity-row` outline. Pass `leading` instead for a vault's coin or a
chain's mark, at 40px. `badge` puts a small mark on the tile's
corner, `progress` while the entry is still running (its crescent turns with the design system's
spinner and stays still under reduced motion), `failed` once it failed, and `waiting` (a clock)
while it waits on the user; give it a `badgeLabel` so a screen reader hears the state.

`amountTone` colors the figure: `in` green for funds arriving, `out` primary (also for an unsigned
figure, such as a vault move's), `muted` while in progress, `failed` struck through in the secondary
color, and `words` smaller in the secondary color for an amount that is words, as a request link's
"Any amount".

A row that needs the user, such as a withdrawal to finalize, takes `actions` under it, styled as
`ActivityListRow`'s. On a desktop, pass the actions as `trailingActions` instead: small capsules
just before the amount, 8px apart, while the rest of the row still opens the entry. Give a second
action the neutral style. `trailingActionsPlacement="afterAmount"` moves them after the amount at
the full button size, for a list whose rows are mostly their actions, as Paylinks' Cancel and Copy
link. Group rows under `SectionHeader tone="muted"` date labels with 6px between rows and 24px
between groups.

`amountDetail` puts a second, smaller line under the amount in the secondary color, such as its
worth in dollars under an asset amount. `ActivityFeedGroup` holds rows as one card divided by lines,
in place of a card per row, for a short list such as an asset's Activity.

`ActivityFeedSkeleton` stands in for the feed while it loads: a date label over `rows` placeholders
with the row's size and the same 6px gap, under one `Shimmer`, so the loaded feed lands without a
jump.

Its title and subtitle follow the row text standard beside a 40px avatar: `--row-title-line-height`
(20px), `--row-text-gap` (4px) and `--row-subtitle-line-height` (16px), 40px in all.
