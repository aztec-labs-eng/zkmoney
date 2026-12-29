---
category: Foundations
---

The vector icon set: custom glyphs traced from the iOS app plus generic 24x24 line icons. `name`
takes a canonical name ("send", "qr-code") or an SF Symbol alias from the SwiftUI app
("paperplane.fill"); unknown names render nothing. `size` sets height (width follows the glyph's
aspect ratio); color inherits from text color unless `color` is set.

Paper draws Phosphor, and the glyphs it draws use Phosphor's regular weight on its 256 grid:
`house`, `wallet`, `receipt`, `arrows-down-up`, `coins` (Savings), `chart-line-up` (Investments),
`clock-counter-clockwise`, `address-book`, `bell`, `qr-code`, `user`, `user-plus`, `search`, `eye`,
`eye-off`, `arrow-down`, `arrow-down-left`, `arrow-up-right`, `arrow-line-right`, `arrow-square-out`
(share), `copy`, `check`, `plus`, `x`, `arrow-left`, and the carets `chevron-left`, `chevron-right`,
`chevron-up` and `chevron-down`. `heart-fill` is the filled weight. Quick actions on a phone use the
bold weight: `arrow-down-bold`, `arrow-down-left-bold`, `arrow-up-right-bold` and
`arrow-line-right-bold`. A move into Savings takes Receive's `arrow-down-left`, and a move to the
Wallet takes Send's `arrow-up-right`. Reach for these names so the wallet stays one family.

The filter glyphs traced from the Activity frames keep their own stroke weight at any size:
`equalizer-line` (the Filters pill, 16px) and `edit-line` (the pencil on a chosen custom range,
13px).

One glyph plays each common role, from Paper: `wallet` for every wallet (zk.money's and any crypto
wallet), `copy`, `chevron-right` for a row or link that opens more, `x` to close or clear,
`arrow-left` to go back, and `plus` and `minus` for adding and stepping. Use these names rather than
a lookalike.

A video's controls take Paper's Phosphor glyphs: `play-fill`, `pause-fill`, `speaker-high` and
`speaker-x` for sound on and off, and `arrow-counter-clockwise` to play it again.

Every icon slot in the system (buttons, rows, pills, nav bars) renders through this component. Never
inline your own SVGs.
