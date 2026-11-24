---
category: Rows & Lists
---
A transaction's outlined row in a feed: a disc, the counterparty over its status and time, and the amount. A long counterparty ends in an ellipsis.

`mark` sets the disc: its glyph, such as an arrow or a link, on the tile's color, and its tone. `credit` and `debit` are funds that moved, and a credit's amount shows green. `pending` is funds still on their way, and `failed` funds that did not move: each badges the disc's corner in its own color, and a failed amount is struck through. `status` leads the line under the name with its label, as "Sending · Today, 14:20".

With `onPress` the top of the tile is a button, read with `accessibilityLabel`; without it the top is one VoiceOver element. `actions` sit under the top in a row of equal 40-point capsules, each with an optional leading icon: `neutral` (the default) is the quiet capsule, `gradient` the action one.
