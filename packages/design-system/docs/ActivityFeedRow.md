---
category: Rows & Lists
---

One entry of the Activity feed: a 40px tile, a title that names the other side ("@cyphergirl",
"Paylink", "Ethereum", "USDS vault") over a line with the state or address and the time ("Sending…",
"0x8d2F…41c9 · 10:12"), and the amount at the end.

The tile is the `icon` glyph in the primary text color on a neutral disc (`--activity-tile`), as
Paper's activity rows draw it (p-L-0/17XV-1, 1L6B-1): the glyph names what happened and the badge
names its state, so the disc carries no color of its own. On its own the row sits on
`--surface-activity-row` inside a 1px `--border-activity-row` outline; in a `RowGroup` it drops both
and the group draws the card and the dividers. Pass `leading` instead for a vault's coin or a
chain's mark, at 40px. `badge` puts a small mark on the tile's corner, `progress` while the entry is
still running (its notched circle turns with the design system's spinner and stays still under
reduced motion), `failed` once it failed, `waiting` (a clock) while it waits, and `recovery` (a
warning triangle) when it needs recovering; give it a `badgeLabel` so a screen reader hears the
state.

`amountTone` colors the figure: `in` green for funds arriving, `out` primary (also for an unsigned
figure, such as a vault move's), `muted` while in progress, `failed` struck through in the secondary
color, and `words` smaller in the secondary color for an amount that is words, as a request link's
"Any amount".

A row that needs the user, such as a withdrawal to finalize, takes `actions` under it, styled as
`ActivityListRow`'s. On a desktop, pass the actions as `trailingActions` instead: 36px capsules just
before the amount, 12px apart and 24px clear of it, so the amounts of every row line up at the end,
as Paper p-D-0 23EU-4 draws Cancel link and Copy link. The rest of the row still opens the entry.
Give the first action the neutral style and name what it cancels, as "Cancel link" or "Cancel
request". Put a list of rows in a `RowGroup` under a `SectionHeader tone="muted"` date label, with
24px between groups. A pointer over the row lights it, and over an action button lights only the
button.

`amountDetail` puts a second, smaller line under the amount in the secondary color, such as its
worth in dollars under an asset amount. `ActivityFeedGroup` holds rows as one card divided by lines,
in place of a card per row, for a short list such as an asset's Activity.

`leaving` lets a row go: it dims to 40% with no buttons and no tap, then folds toward its middle in
0.35s while its room closes, and the divider under it goes with it. `later` folds after 1.5s, as
Requests does with a request just cancelled; `now` folds at once; `held` stays dimmed, as a split
while its cancel publishes. The list drops the row once it has folded.

`ActivityFeedSkeleton` stands in for the feed while it loads: a date label over `rows` placeholders
with the row's size and the same 6px gap, under one `Shimmer`, so the loaded feed lands without a
jump.

Its title and subtitle take the row text tokens for a 40px avatar, `--row-40-*` in `styles.css`: a
16px title on a 20px line, a 4px gap and a 12px subtitle on a 16px line.
