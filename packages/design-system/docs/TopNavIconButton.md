---
category: Buttons
---

40x40 glass-circle icon button for nav-bar slots: an `Icon` (16px, white) inside a
`GlassCircleButton`. Pass `icon` (e.g. "search", "filter", "ellipsis") and an `ariaLabel`.

`variant="outline"` is the shell's action-bar button: a 40px rounded square (12px radius) on
`--surface-card` with a `--border-panel` outline and a 24px glyph; put it in a `TopBar`.
`variant="brand"` is the same square filled with `--gradient-brand`, such as the phone's account
button. `badge` pins a node, such as an `AlertBadge`, to the top-right corner, and `overlay` lays a
node over the whole circle without catching the pointer, such as a progress ring. For a button that
opens something, `expanded`, `hasPopup` and `controls` set `aria-expanded`, `aria-haspopup` and
`aria-controls`.

Use in the leading/trailing slots of `TopNavBar` and `ScreenNavBar`; cluster two or three with an
8px gap for multiple actions. For arbitrary content or a decorative (non-tappable) circle, drop down
to `GlassCircleButton`.
