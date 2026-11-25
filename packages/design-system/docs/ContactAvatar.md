---
category: Avatars
---

A contact's avatar, by the rule frame `2637:49624`. `kind="friend"` is a person on zk.money: the
brand gradient with the first letter of the @tag, the same pair for every friend. `kind="wallet"` is
an external wallet with no saved logo: a neutral `--surface-icon` disc with a wallet glyph, never
the gradient and never a letter. `kind="logo"` shows the wallet's or app's logo from `src`, and
falls back to the wallet tile without one.

44px in a list row, 36px in an `IdentityPill`. For a person who is not a contact yet, such as a
requester outside the book, use `GradientInitialAvatar` with `avatarColors`.
