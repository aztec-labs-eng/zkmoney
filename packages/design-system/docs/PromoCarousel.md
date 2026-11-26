---
category: Banners
---
A sideways row of `PromoCard`s (300x87, 12px apart) that snaps to each card. It scrolls natively by touch and trackpad, a mouse can drag it, and while more cards lie to the right a round brand-gradient button sits over a fade at the right edge and scrolls one card; once scrolled, a matching button on the left scrolls back. A mouse drag glides to the nearest card when released, and the click that ends a drag does not press the card it started on. Both buttons take their labels from `nextLabel` and `previousLabel`, and `ariaLabel` names the region. The track keeps room inside its scroller for the cards' glow, so the row's box stays 87px tall.

`PromoCard` takes a `title`, an optional 11px `body` and an `art` slot (such as a stack of network icons with a count), on one of three glowing fills: `gold` for the golden ticket (16px radius), `violet` for funding an app and `green` for bridging out (12px radius). The cards have no border. The fills keep their look in the light theme, and the text on them stays white. `onClick` makes the card a button with a 20px chevron at its right that lifts on hover and keyboard focus and shows a glow in its tone's color underneath (`zkm-glow zkm-glow--hover`, tinted by `--glow-color`); at rest, and on touch, there is no glow.

Use it for the Explore row on Portfolio. One-off announcements use `PromoBanner`.
