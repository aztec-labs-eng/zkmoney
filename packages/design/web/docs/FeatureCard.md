---
category: Banners
---

A page's lead card on `--surface-faint` with a `--border-card` outline: a 20px `title` over a 14px
`body`, then an `art` slot (such as a stack of network icons) or an `action` capsule ("Create link"
with a chevron). The whole card is the action's button, and the capsule only marks it; without an
`action`, `onClick` makes the whole card a button.

With an `icon`, the card lays out in one row on `--surface-card`: a 40px brand tile, a 16px gradient
`title` over a 12px `body`, and a chevron when `onClick` makes it a button. Settings' "Help us
improve zk.money" and "Report a bug" use it.

Lay cards out with `FeatureCardRow`: two equal columns 12px apart that stack below 640px
(`--breakpoint-phone`). Use them for the two ways to pay at the top of Payments; a row of many
promotions is a `PromoCarousel`.

Its title and subtitle take the row text tokens for a 40px avatar, `--row-40-*` in `styles.css`: a
16px title on a 20px line, a 4px gap and a 12px subtitle on a 16px line.
