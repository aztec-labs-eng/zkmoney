---
category: Rows & Lists
---

One holding in a list, such as a Savings vault: a 40px coin, the asset's symbol over what it earns
on the left, and its worth over a `RatePill size="sm"` on the right. `badge` sits beside the title,
as `ComingSoonPill size="sm" label="New"` for a holding just added. Every slot takes a node, so a
loading row passes `SkeletonBlock`s.

The row is a 70px card of its own (`--surface-faint`, hairline border, `--radius-12`); stack rows
16px apart in a card. Unlike `ListRow`, its title is plain 16px text, not a gradient, and its
trailing side holds two lines.

`valueBusy` is for a worth still being read, as in `MenuList`: the value shimmers like
`BalanceHeroCard`'s busy amount (`zkm-glyph-shimmer`, `aria-busy`), and with no `value` yet a
shimmering placeholder stands in for it.

`onClick` makes the row a button that ends in a `RowChevron`.

The title keeps to one line; a long `subtitle` wraps and the row grows past 70px, so a vault's rate
name ("Steakhouse Prime on Morpho") stays whole at phone width. `HoldingSelect` shares the rule.

Its title and subtitle take the row text tokens for a 40px avatar, `--row-40-*` in `styles.css`: a
16px title on a 20px line, a 4px gap and a 12px subtitle on a 16px line.
