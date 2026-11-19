---
category: Navigation
---
A 44px search input with a leading magnifying glass, on `--surface-faint` with a `--border-field` outline. Every input attribute reaches the `<input>` and a ref forwards to it, so give it a `placeholder` and an `aria-label`; `className` styles the frame.

`suffix` shows muted text after the input, such as ".zk.money" on a tag search. It sits in `SideNav`'s `search` slot on wide screens and in `TopBar`'s `leading` slot on a phone.

`variant="pill"` is the 56px capsule on `--surface-card` with no glyph and a 16px input, as New payment's recipient field. `trailing` puts a control at its end, such as a Paste or Clear `PillButton`.
