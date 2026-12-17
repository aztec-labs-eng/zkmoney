---
category: Navigation
---

The one text link: a label in the medium weight and the primary text color, as "View all contacts"
on Send, with no underline until a pointer rests on it. Every text link in the wallet uses it,
whether it acts in place, such as "Scan QR code", or opens another page, such as "Which passkey
managers work?".

- `size` takes one of the standard font sizes, `12`, `13`, `14` or `16` (`--font-size-*`); it is 14
  by default.
- `leadingIcon` and `trailingIcon` put an icon before or after the label, at the label's size and
  color, as "‹ Savings" or "Scan QR code" with its scan mark.
- `inline` sets it inside a sentence: it takes the sentence's own size and line height and drops its
  padding, as "Log in" in "Already have an account? Log in".
- `href` makes it a link that opens in a new tab; without it, it is a button that calls `onClick`.
- `disabled` sets it in the secondary text color.
- `gradient` sets it in the link gradient, `--link-from` to `--link-to`, with its icons in
  `--link-from`. Pointed at, the lighter end reaches further across. The actions of New request and
  Split a bill take it, as "Split this amount with friends" and "Set custom amounts", and so does
  the sign-in link after "Already have an account?" (Paper p-Q-5 1HDR-7). A label that is not a
  button, as a settings row's trailing "Edit", takes the `zkm-gradient-link` class, and lifts when
  its row is pointed at.

A filled or outlined control is a button, not a text link: use `PillButton` or
`PrimaryGradientButton`.
