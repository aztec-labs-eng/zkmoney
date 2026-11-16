---
category: Navigation
---

The shell's action bar above the content: `--shell-topbar-height` tall, its `children` right-aligned
24px apart. Pass `TopNavIconButton`s with `variant="outline"` and an `AccountPill`.

`banner` holds a status, such as a running transaction, in the room the actions leave. It sits left
of the actions and shrinks first, so it never covers them. Once even its minimum width (its
content's min-content, capped at the bar's width) no longer fits beside them, it moves to its own
line under them and the bar grows, pushing the page down. Give the banner a min-content of what must
stay readable (a title, and the part of a hint that carries the instruction) and let the rest
shrink. While the banner has its own line the bar carries `zkm-top-bar--banner-wrapped`, so the
banner can use the full line, such as wrapping its hint under its title instead of truncating it.

`leading` holds what starts the bar, such as a `SearchField` on a phone. At phone width
(`--breakpoint-phone`) the bar tightens to 16px padding and 12px gaps, `leading` takes the free
width, and the `AccountPill` shows only its avatar.
