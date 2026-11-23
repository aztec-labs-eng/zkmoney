---
category: Navigation
---
A 44px search input with a leading magnifying glass, on `--surface-faint` with a `--border-field` outline. Every input attribute reaches the `<input>` and a ref forwards to it, so give it a `placeholder` and an `aria-label`; `className` styles the frame.

`suffix` shows muted text after the input, such as ".zk.money" on a tag search. It sits in `SideNav`'s `search` slot on wide screens and in `TopBar`'s `leading` slot on a phone.

While it is typed in, its outline turns `--border-field-focus` (the theme's 400 blue) in place of a focus ring, so the field keeps its shape and the lit border is also the keyboard focus indicator. The wallet's phone top-bar search takes the same token.
