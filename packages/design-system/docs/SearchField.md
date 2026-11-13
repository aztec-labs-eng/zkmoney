---
category: Navigation
---
A 44px search input with a leading magnifying glass, on `--surface-faint` with a `--border-field` outline. Every input attribute reaches the `<input>` and a ref forwards to it, so give it a `placeholder` and an `aria-label`; `className` styles the frame.

`suffix` shows muted text after the input, such as ".zk.money" on a tag search. It sits in `SideNav`'s `search` slot on wide screens and in `TopBar`'s `leading` slot on a phone.
