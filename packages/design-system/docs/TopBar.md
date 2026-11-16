---
category: Navigation
---

The shell's action bar above the content: `--shell-topbar-height` tall, its `children` right-aligned
24px apart. Pass `TopNavIconButton`s with `variant="outline"` and an `AccountPill`.

`banner` holds a status, such as a running transaction, in the room the actions leave. It sits left
of the actions and shrinks first, so it never covers them. Once even its minimum width (its
content's min-content, capped at the bar's width) no longer fits beside them, it moves to its own
line under them and the bar grows, pushing the page down. Give the banner a min-content of what must
stay readable (a title) and let the rest shrink to nothing.

`leading` holds what starts the bar, such as a `SearchField` on a phone. At phone width
(`--breakpoint-phone`) the bar tightens to 16px padding and 12px gaps, `leading` takes the free
width, and the `AccountPill` shows only its avatar.
