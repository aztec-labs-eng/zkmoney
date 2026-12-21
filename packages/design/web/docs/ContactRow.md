---
category: Rows & Lists
---

Contact list row: initial avatar, gradient title, muted subtitle, trailing chevron. Pass a bare or
`@`-prefixed handle for L2 contacts (title becomes `@handle`, subtitle "zk.money"). For L1 wallets
set `isL1` and pass the truncated address as `tag`: with a `name` the label becomes the title and
the address the subtitle, and without one the title is "Ethereum wallet" over the address. Callers
pass the name wallet-features' `shownContactName` gives, which leaves out the placeholder an
unlabeled wallet's record stores.

The avatar is indigo for a saved zk.money contact and grey for someone not in the contact book: pass
`saved={false}` for a recent person you haven't saved. It defaults to `true`. An L1 wallet (`isL1`)
shows `ContactAvatar`'s wallet tile, never a letter of its address.

`contactRowLabels` returns the same title, subtitle and avatar-initial source without the row, for a
list that lays contacts out in another row, such as a `MenuListRow`.

With `onOpen` in place of `onClick`, the row itself is not a button: only the avatar and name open
the contact, named for assistive tech by `openLabel`, and `trailing` holds its own control, such as
a "Request" button that acts on its own.

Its title and subtitle take the row text tokens for a 40px avatar, `--row-40-*` in `styles.css`: a
16px title on a 20px line, a 4px gap and a 12px subtitle on a 16px line.
