---
category: Banners
---

A sideways row of `PromoCard`s (300x87, 12px apart) that snaps to each card. It scrolls natively by
touch and trackpad, a mouse can drag it, and the keyboard reaches each card in turn, which scrolls
it into view. It has no scroll buttons. While more cards lie to one side, that edge of the track
fades out through a mask, so the page's own background shows through. A mouse drag glides to the
nearest card when released, and the click that ends a drag does not press the card it started on.
`ariaLabel` names the region. The track keeps room inside its scroller for the cards' glow, so the
row's box stays 87px tall.

`PromoCard` takes a `title`, an optional 11px `body` and an `art` slot (such as a stack of network
icons with a count), on the theme's muted card fill (`--surface-card`) with a 16px radius and no
border. Its title is `--text-primary` and its body `--text-secondary`, so both follow the theme.
`onClick` makes the card a button with a 20px chevron at its right that takes the shared hover fill
(`zkm-hover`).

Use it for the Explore row on Portfolio. One-off announcements use `PromoBanner`.
