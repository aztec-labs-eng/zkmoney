---
category: Rows & Lists
---
A search result. By default it is the tappable row of the older recipient search: placeholder dot avatar, white title, muted subtitle, on a black 45% translucent card with a subtle border, so results read as an overlay list above the keyboard. Use it for tag, email, or address matches; that row carries no status or amount.

`variant="card"` is New payment's result: a `--surface-faint` card with a `--border-card` outline, a 16px title over a 13px subtitle, both ending in an ellipsis. `leading` replaces the dot with an avatar, such as a `ContactAvatar`. `rating` sits after the labels, such as a `PrivacyRating`. `actions` puts buttons at the end, such as a neutral Request and a brand Send `PillButton`; a row with actions is not a button itself, so give it no `onClick`. On a phone the labels wrap and the actions take a full-width line under them, sharing it equally. `note` adds a line under a hairline at the foot, led by a caution glyph, as "First time sending here. Check the address before you send."
