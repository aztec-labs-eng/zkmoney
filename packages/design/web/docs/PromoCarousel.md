---
category: Banners
---

A sideways row of `PromoCard`s that snaps to each card. Where each card has room for its title (a
row wider than 760px), three sit side by side, 16px apart. A narrower row, as on a phone, shows one
and a half, 8px apart, each card 256px wide, so the cut card says there is more. The width comes
from the row itself through a container query, not from the window. It scrolls natively by touch and
trackpad, a mouse can drag it, and the keyboard reaches each card in turn, which scrolls it into
view. It has no scroll buttons. A mouse drag glides to the nearest card when released, and the click
that ends a drag does not press the card it started on. `ariaLabel` names the region.

`PromoCard` is 88px tall with a 16px radius on the card surface, as the Accounts list. It takes a
`title` (16px, a 20px line), an optional `body` (13px, a 16px line, secondary) 4px under it, and an
`icon` centered on its right, a 20px glyph in a 40px `--surface-strong` disc (Paper
01M90XKNP5ZJ91DYCJ72SGT4T8 b97I). Both lines end in an ellipsis rather than wrap. `onClick` makes
the card a button that lifts on press and shades on hover.

Use it for the Explore row on Accounts. One-off announcements use `PromoBanner`.
