---
category: Rows & Lists
---
The placeholder rows a feed shows while it loads, as the web's `ActivityFeedSkeleton`: `rows` rows shaped like an `ActivityRow`, with blocks where the tile, the title, the time and the amount will be, and a hairline between each two. It returns the rows alone, for the `RowGroup` or `Card` they stand in.

Each row is a `Shimmer` with `SkeletonBlock`s, so a soft light sweeps across its blocks as on the web.
