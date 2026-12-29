---
category: Avatars
---

A contact's avatar, by the rule frame `2637:49624`. `kind="friend"` is a person on zk.money: the
`GradientInitialAvatar` with the first letter of the @tag, indigo while `saved` (the default) and grey
for someone not in the contact book. `kind="wallet"` is an external
wallet with no saved logo: a grey `--avatar-other` disc with a wallet glyph in the primary text color,
never a letter. `kind="logo"` shows the wallet's or app's logo from `src`, and
falls back to the wallet tile without one.

40px in a list row, 36px in an `IdentityPill`. For a person who is not a contact yet, pass
`saved={false}`, or use `GradientInitialAvatar` with `tone="other"`.
