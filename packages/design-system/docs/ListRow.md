---
category: Rows & Lists
---

Payment-method picker row: leading slot (typically an `IconCircle`), gradient title over a muted
subtitle, trailing chrome (`RowChevron`). `disabled` drops the gradient and dims both lines to
#565656; pair it with `floatingTrailing` and a `ComingSoonPill` so the badge floats top-right and
the subtitle keeps full width.

Rows are not buttons themselves; wrap them or handle taps in the parent.

Its title and subtitle follow the row text standard beside a 40px avatar: `--row-title-line-height`
(20px), `--row-text-gap` (4px) and `--row-subtitle-line-height` (16px), 40px in all.
