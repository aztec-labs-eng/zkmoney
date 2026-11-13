---
category: Banners
---
A sideways row of `PromoCard`s (300x87, 12px apart) that scrolls natively and snaps to each card. While more cards lie to the right, a round brand-gradient button sits over a fade at the right edge and scrolls one card; once scrolled, a matching button on the left scrolls back. Both take their labels from `nextLabel` and `previousLabel`, and `ariaLabel` names the region.

`PromoCard` takes a `title`, an optional 11px `body` and an `art` slot (such as a stack of network icons with a count), on one of three glowing fills: `gold` for the golden ticket, `violet` for funding an app, `green` for withdrawing to a fresh address. The fills keep their look in the light theme, and the text on them stays white. `onClick` makes the card a button.

Use it for the Explore row on Portfolio. One-off announcements use `PromoBanner`.
