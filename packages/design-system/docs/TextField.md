---
category: Forms
---

Labeled single-line input on the translucent dark field surface. `error` puts a message under the
field and paints the pink ring; `valid` paints the green ring once the value has checked out, such
as a pasted Ethereum address. `suffix` is fixed text after the value, such as ".zk.money" after a
tag. `onClear` shows a `ClearButton` while the field holds a value. `trailing` takes any other
control, such as a paste chip.

The browser's help is off by default: `autoComplete` is "off", `autoCapitalize` is "none" and
`spellCheck` is false, so an address, a tag or a code stays as typed. A field that wants help sets
it, such as `autoComplete="name"` for the user's own name or `autoCapitalize="sentences"` and
`spellCheck` for a note. Autocorrect is always off.

A click anywhere in the box focuses the input. The label above it does not: it only names the input.

While it is typed in, the box draws a 1px edge in the indigo accent (#5762EA) and, outside it, a
3px halo of the same accent at 14%: the `--shadow-field-focus` token. That focus is the one text-field focus in the wallet and also its
keyboard focus indicator: `SearchField` draws it, and any other text box gets it by carrying the
`zkm-field-focus` class, as the wallet's amount, address, tag, note and settings boxes do.

Every input draws its resting edge the same way: an inset 1px shadow in the `--field-edge` color,
never a border, from the one shared rule in `styles.css` that covers `TextField`'s box,
`SearchField` and every `zkm-field-focus` box. An input has no edge at rest, as Paper draws it: `TextField`'s box and the deposit amount set `--field-edge` to transparent, and a box that needs an edge sets its own, as the side navigation's search field does. Inside a grey block (`Card`, `RowGroup`, the wallet's `ww-contacts__group`) the box is a darker well with an edge, as Paper p-Q-5 1707-1 draws Split a bill's amounts: the block sets `--block-well` to `--surface-block-well` and `--block-well-edge` to `--border-hairline`, and the box reads them. Focus draws its edge inside the box and its halo outside, so a focused input keeps its size; a button inside the box, as a stepper's minus or plus, takes focus without it. A box in the error or valid state sets
`--field-state-edge` to pink or green, and keeps that edge at rest and inside the halo.

The label above the box takes the field label tokens in `styles.css`: `--field-label-size` (12px),
`--field-label-weight` (500), `--field-label-line-height` (18px) and `--field-label-gap` (4px) down
to the box. The wallet's other input labels use the same tokens.
