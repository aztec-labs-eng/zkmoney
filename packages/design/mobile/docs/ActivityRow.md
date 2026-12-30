---
category: Rows & Lists
---
A transaction's row in a `RowGroup`, as the web's `ActivityFeedRow`: a round tile, the other side over what happened and when, and the amount. A long counterparty ends in an ellipsis.

The tile draws `icon`, such as an arrow or a link, or the logo of `coin` or the initial of `person` in its place. `badge` marks its corner: `progress` a ring, `failed` a cross, `waiting` a clock and `recovery` a warning triangle, each read by its `label`. `detail` leads the line under the name, as "Moved from Wallet · 12:24". A row that says what it is doing instead, such as "Sending…", has an empty `timestamp`.

`tone` colors the amount: `in` green for money that came in, `out` the text's color, `muted` for money still moving, and `failed` struck through.

With `onPress` the top of the row is a button, read with `accessibilityLabel`; without it the top is one VoiceOver element. `actions` sit under the top in a row of equal 40-point capsules, each with an optional leading icon: `neutral` (the default) is the quiet capsule, `gradient` the action one, and a `disabled` one is dimmed.
