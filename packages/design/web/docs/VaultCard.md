---
category: Cards
---

One Savings vault as a card, as each card under "Vaults": a 40px coin, the asset's `title` (16px)
over the rate's name in `subtitle`, and the `rate` (a `RatePill size="sm"`) at the top right; under
them the vault's `value` at 32px and a `note`. `noteTone="positive"` sets the note in green, for
what the vault has earned ("+$11.20 earned so far"); the default muted tone is for a line such as
"No funds here yet". A long `subtitle` wraps onto a second line rather than being cut off, since it
names who runs the vault. `badge` sits beside the title, as `ComingSoonPill size="sm" label="New"`.

`valueBusy` is for a worth still being read, as in `MenuList`: the value shimmers like
`BalanceHeroCard`'s busy amount (`zkm-glyph-shimmer`, `aria-busy`), and with no `value` yet a
shimmering placeholder of the value's size stands in for it.

While a vault is read, the card takes `SkeletonBlock`s in its icon, title, subtitle and value slots
inside one `Shimmer`, so the placeholder keeps the card's shape.

The card is `--surface-card` with a `--border-panel` hairline, `--radius-16` and 24px padding.
`onClick` makes it a button, as one that opens the vault's details; it takes the shared hover fill
(see Hover).

Lay cards out in a grid: two to a row on desktop, one on a phone. For a vault inside a list or a
sheet, use `HoldingRow`.
