---
category: Buttons
---

40x40 glass-circle icon button for nav-bar slots: an `Icon` (16px, white) inside a
`GlassCircleButton`. Pass `icon` (e.g. "search", "filter", "ellipsis") and an `ariaLabel`.

`variant="outline"` is the shell's action-bar button: a 40px square with 12px corners on
`--surface-card` with a `--border-panel` outline and a 24px glyph. In the desktop `TopBar` it is a
circle, as Paper 01M90XKNP5ZJ91DYCJ72SGT4T8 b94F draws it. `variant="brand"` is the same square
filled with `--gradient-brand`, such as the phone's account button. `variant="sheet"` is a modal's
back (`arrow-left`) or close (`x`): a 36px disc on `--surface-sheet-button` with a 16px
`--text-primary` glyph and the hover fill (Paper 1H3W-7). `iconSize` sets the glyph's size where its
drawing fills more of its box than its neighbors', so it reads the same size beside them, as the
18px logout glyph. `badge` pins a node, such as a `CountBadge`, to the top-right corner, and
`overlay` lays a node over the whole circle without catching the pointer, such as a progress ring.
For a button that opens something, `expanded`, `hasPopup` and `controls` set `aria-expanded`,
`aria-haspopup` and `aria-controls`.

Use in the leading/trailing slots of `TopNavBar` and `ScreenNavBar`; cluster two or three with an
8px gap for multiple actions. For arbitrary content or a decorative (non-tappable) circle, drop down
to `GlassCircleButton`.
