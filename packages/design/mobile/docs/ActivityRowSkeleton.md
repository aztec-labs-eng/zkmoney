---
category: Rows & Lists
---
The placeholder rows a feed shows while it loads, the web wallet's `ActivityListSkeleton`: `rows` outlined rows shaped like an `ActivityRow`, with blocks where the avatar, the title, the time and the amount will be. It returns the rows alone, so they take the gap of the list they stand in, as the rows they stand for do.

Each row is a `Shimmer` with `SkeletonBlock`s, so a soft light sweeps across its blocks as on the web.
