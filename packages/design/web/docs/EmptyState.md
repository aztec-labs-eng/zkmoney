---
category: Status & Feedback
---

Stands where a list has nothing to show yet, as Figma's "Empty State" (3297:4714) draws it on
Requests: a centered column inside a 16px-radius box on `--surface-empty` with a dashed
`--border-empty` outline (6px dashes, 6px gaps), padded 48px over and under and 24px either side. A
48px `--surface-empty-icon` disc holds a 24px `icon` in `--text-secondary` (leave out `icon` for no
disc), then an 18px `title` and a 14px `body` in `--text-secondary`, at most 400px wide.

Leave out `title` and `icon` for a plain placeholder block that carries one message, as each side of
Requests does when only that side is empty ("No requests to you."), and New request does when there
are no contacts to pick. The frame's action button is hidden, so the component has none.

The dashes are a mask on a `::before` layer, not `border-style: dashed`, because a CSS dashed border
cannot set its dash length; the layer's color is the token, so it follows the theme. Use it inside a
page's content. A section that is not open yet is `ComingSoonCard`.
