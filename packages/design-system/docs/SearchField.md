---
category: Navigation
---

A search input with a leading 18px magnifying glass on `--surface-faint`. The default `size="md"` is
the input Paper p-L-0 160V-1 draws over the network and token lists: at least 48px tall, 12px by
16px padding, a 12px gap and 14px medium text on a 21px line. It has a resting edge only on a block
of its own fill: a card, where it takes the card's `--block-well-edge`, or a menu, where it takes
`--border-menu-field`, as the payment method menu's search. Its edge and focus ring are the shared inset shadow every input draws (see `TextField`), so focus never resizes
it. Every input attribute reaches the `<input>` and a ref forwards to it, so give it a `placeholder`
and an `aria-label`; `className` styles the frame. Autocomplete, autocorrect, autocapitalize and
spellcheck are off unless a prop turns one on.

`suffix` shows muted text after the input, such as ".zk.money" on a tag search. `size="sm"` is the
navigation's 44px field with a `--border-field` edge, in `SideNav`'s `search` slot on wide screens,
where it is a capsule (Paper 01M90XKNP5ZJ91DYCJ72SGT4T8 b9EG), and in `TopBar`'s `leading` slot on a
phone, with 12px corners.

While it is typed in, it draws the shared text-field focus, `--shadow-field-focus`: a 1px edge in the
indigo accent (#5762EA) with a 3px halo of the accent at 14%, the same as `TextField` and every
other input. It is also the keyboard focus indicator.

`size="lg"` is the 56px capsule a page leads with, as Send's and Contacts': a `--surface-search`
fill with no edge on the page, a 16px backdrop blur and 15px text. `trailing` takes what follows
the input, usually a `SearchFieldButton`: the "Paste" capsule while the field is empty, and an
icon-only close circle that clears it once it holds text.

`SearchFieldButton` is a 40px capsule on `--surface-icon` with a 14px glyph and a 14px semibold
label; `iconOnly` makes it a 40px circle. On a phone (640px and under) the capsule drops its label
and becomes the same circle, so the placeholder keeps its room. The label is always its accessible
name.
