---
category: Rows & Lists
---
One entry of the Activity feed: a 44px tile, a title that says what happened ("Sent to @cyphergirl", "Deposit from Ethereum") over a time or status line, and the amount at the end.

The tile is a glyph on a tint picked by `tone`: `out` for funds leaving (sent, withdrawals), `in` for funds arriving (received, deposits) and `move` for a move between the user's own accounts. Pass `leading` instead for a vault's coin or a chain's mark. `badge` puts a small mark on the tile's corner, `progress` while the entry is still running (its crescent turns with the design system's spinner and stays still under reduced motion) and `failed` once it failed; give it a `badgeLabel` so a screen reader hears the state.

`amountTone` colors the figure: `in` green for funds arriving, `out` primary, `muted` while in progress, and `failed` struck through in the secondary color.

A row that needs the user, such as a withdrawal to finalize, takes `actions` under it, styled as `ActivityListRow`'s. Group rows under `SectionHeader tone="muted"` date labels with 6px between rows and 24px between groups.

`ActivityFeedSkeleton` stands in for the feed while it loads: a date label over `rows` placeholders with the row's size and the same 6px gap, under one `Shimmer`, so the loaded feed lands without a jump.
