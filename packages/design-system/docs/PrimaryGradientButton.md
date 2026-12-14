---
category: Buttons
---

The primary CTA — a full-width 48px capsule. Use `buttonStyle="gradient"` (default) for the single
most important action on a screen and `buttonStyle="dark"` for the secondary/dismiss action stacked
under it (e.g. "Keep waiting" under a destructive confirm); the dark variant is a liquid-glass
capsule that frosts and refracts the content behind it, so place it over real content rather than a
flat fill. `buttonStyle="secondary"` is a capsule on flat `--surface-strong` with no border, as Paper p-D-0 23EU-4 draws it; its 14px icons are sized
for arrows. `leadingIconSize` sizes a leading glyph that is not an arrow, as 20 for New request's
Share and Copy link. Set `isLoading` while a transaction is proving; the label hides and a white
spinner shows. Use `trailingIcon="arrow-right"` on onboarding/continue flows. Use
`buttonStyle="plain"`, a flat gray capsule, on a sheet whose only action is to close it.

One gradient button per screen. Pair with `DestructiveActionButton` in cancel sheets.

`isDimmed` draws the disabled look but keeps the tap, for a form whose Save points at the first
field still empty instead of doing nothing, as Other ways to pay's.

The label is 16px at weight 500 on a 24px line, 8px from its icons, as Paper p-Q-5 15ON-1 draws
Share and Copy link.
