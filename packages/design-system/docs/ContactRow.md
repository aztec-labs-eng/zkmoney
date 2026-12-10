---
category: Rows & Lists
---

Contact list row: initial avatar, gradient title, muted subtitle, trailing
chevron. Pass a bare or `@`-prefixed handle for L2 contacts (title becomes `@handle`, subtitle
"zk.money"). For L1 wallets set `isL1` and pass the truncated address as `tag`: with a `name` the
label becomes the title and the address the subtitle, and without one the title is "Ethereum wallet"
over the address. Callers pass the name wallet-features' `shownContactName` gives, which leaves out
the placeholder an unlabeled wallet's record stores.

The avatar is indigo for a saved zk.money contact and grey for someone not in the contact book and
for every L1 wallet (`isL1`): pass `saved={false}` for a recent person you haven't saved. It
defaults to `true`.

`contactRowLabels` returns the same title, subtitle and avatar-initial source without the row, for a
list that lays contacts out in another row, such as a `MenuListRow`.

With `onOpen` in place of `onClick`, the row itself is not a button: only the avatar and name open
the contact, named for assistive tech by `openLabel`, and `trailing` holds its own control, such as
a "Request" button that acts on its own.

Its title and subtitle follow the row text standard beside a 40px avatar: `--row-title-line-height`
(20px), `--row-text-gap` (4px) and `--row-subtitle-line-height` (16px), 40px in all.
