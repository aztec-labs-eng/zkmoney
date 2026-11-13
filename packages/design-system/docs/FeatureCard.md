---
category: Banners
---
A page's lead card on `--surface-faint` with a `--border-card` outline: a 20px `title` over a 14px `body`, then an `art` slot (such as a stack of network icons) or an `action` capsule ("Create link" with a chevron). Without an `action`, `onClick` makes the whole card a button.

Lay cards out with `FeatureCardRow`: two equal columns 12px apart that stack below 640px (`--breakpoint-phone`). Use them for the two ways to pay at the top of Payments; a row of many promotions is a `PromoCarousel`.
