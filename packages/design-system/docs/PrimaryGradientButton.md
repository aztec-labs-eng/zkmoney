---
category: Buttons
---
The primary CTA — a full-width 56px capsule. Use `buttonStyle="gradient"` (default) for the single most important action on a screen and `buttonStyle="dark"` for the secondary/dismiss action stacked under it (e.g. "Keep waiting" under a destructive confirm); the dark variant is a liquid-glass capsule that frosts and refracts the content behind it, so place it over real content rather than a flat fill. On a flat fill (a sheet, the plain canvas), where glass is invisible, use `buttonStyle="secondary"` instead: a charcoal liquid-glass capsule with a lit rim and 14px icons. Set `isLoading` while a transaction is proving; the label hides and a white spinner shows. Use `trailingIcon="arrow-right"` on onboarding/continue flows. Use `buttonStyle="plain"`, a flat gray capsule, on a sheet whose only action is to close it.

One gradient button per screen. Pair with `DestructiveActionButton` in cancel sheets.
