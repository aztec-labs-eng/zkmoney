---
category: Navigation
---

A 44px search input with a leading magnifying glass, on `--surface-faint` with a `--border-field`
edge, drawn as an inset shadow like every other input (see `TextField`), so focus never resizes it.
Every input attribute reaches the `<input>` and a ref forwards to it, so give it a `placeholder` and
an `aria-label`; `className` styles the frame. Autocomplete, autocorrect, autocapitalize and
spellcheck are off unless a prop turns one on.

`suffix` shows muted text after the input, such as ".zk.money" on a tag search. It sits in
`SideNav`'s `search` slot on wide screens and in `TopBar`'s `leading` slot on a phone.

While it is typed in, it draws the shared text-field focus, a 1px `--shadow-field-focus` ring in the
indigo accent (#5762EA), the same as `TextField` and every other input. The ring is also the
keyboard focus indicator.

`size="lg"` is the 56px capsule a page leads with, as Send's and Contacts': a `--surface-search`
fill, a `--border-search` edge, a 16px backdrop blur and 15px text. `trailing` takes what follows
the input, usually a `SearchFieldButton`: the "Paste" capsule while the field is empty, and an
icon-only close circle that clears it once it holds text.

`SearchFieldButton` is a 40px capsule on `--surface-icon` with a 14px glyph and a 14px semibold
label; `iconOnly` makes it a 40px circle. On a phone (640px and under) the capsule drops its label
and becomes the same circle, so the placeholder keeps its room. The label is always its accessible
name.
