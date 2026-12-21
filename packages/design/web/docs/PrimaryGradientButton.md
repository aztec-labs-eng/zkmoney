---
category: Buttons
---

The primary CTA — a full-width 48px capsule. Use `buttonStyle="gradient"` (default) for the single
most important action on a screen and `buttonStyle="secondary"` for the action beside or under it
(e.g. "I've sent it" beside "Open Revolut", Paper p-Q-5 1HC9-7): a capsule on flat
`--surface-strong` with no border, as Paper p-D-0 23EU-4 draws it; its 14px icons are sized
for arrows. `leadingIconSize` sizes a leading glyph that is not an arrow, as 20 for New request's
Share and Copy link. Set `isLoading` while a transaction is proving; the label hides and a white
spinner shows. Use `trailingIcon="arrow-right"` on onboarding/continue flows. Use
`buttonStyle="plain"`, a flat gray capsule, on a sheet whose only action is to close it.

`buttonStyle="danger"` is the irreversible choice in a confirm sheet, as "Cancel request": a flat
`--surface-pink` capsule with an `--accent-pink` label and no edge, as Paper p-Q-5 a2L6E draws it.
Put it on the right of its secondary "Keep" in a `zkm-btn-pair` row, two equal columns 12px apart.

One gradient button per screen.

`href` makes it a link that opens the page in a new tab, as Investments' "Join waitlist" opens the mailing list. A loading or disabled button stays a button.

`isDimmed` draws the disabled look but keeps the tap, for a form whose Save points at the first
field still empty instead of doing nothing, as Other ways to pay's.

The label is 16px at weight 500 on a 24px line, 8px from its icons, as Paper p-Q-5 15ON-1 draws
Share and Copy link.

`ariaLabel` names the button when an icon stands for a word of its title, as "Share on" and the X
logo, named "Share on X".
