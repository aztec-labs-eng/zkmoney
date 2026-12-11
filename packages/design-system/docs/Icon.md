---
category: Foundations
---

The vector icon set: custom glyphs traced from the iOS app plus generic 24x24 line icons. `name`
takes a canonical name ("send", "qr-code") or an SF Symbol alias from the SwiftUI app
("paperplane.fill"); unknown names render nothing. `size` sets height (width follows the glyph's
aspect ratio); color inherits from text color unless `color` is set.

The Remix line glyphs named after their Remix source (`home-3-line`, `line-chart-line`,
`coins-line`, `safe-line`, `history-line`, `contacts-book-line`, `notification-2-line`,
`qr-code-line`, `eye-line`, `arrow-down-line`, `arrow-right-up-line`, `arrow-up-down-line`,
`arrow-left-down-line`, `expand-right-line`, `arrow-left-right-fill`, `plus`, `hearts-fill`,
`magnifying-glass`, `arrow-down-s-line`, `arrow-up-s-line`) are the shell's: the side navigation,
the top bar and the menu pages. Prefer them there so the shell stays one family.

The filter glyphs traced from the Activity frames keep their own stroke weight at any size:
`equalizer-line` (the Filters pill, 16px) and `edit-line` (the pencil on a chosen custom range,
13px).

One glyph plays each common role, from Paper: `wallet` for every wallet (zk.money's and any crypto
wallet), `copy`, `chevron-right` for a row or link that opens more, `x` to close or clear,
`arrow-left` to go back, and `plus` and `minus` for adding and stepping. Use these names rather than
a lookalike.

Every icon slot in the system (buttons, rows, pills, nav bars) renders through this component. Never
inline your own SVGs.
