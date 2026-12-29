---
category: Navigation
---

The shell's action bar above the content: `--shell-topbar-height` tall, its `children` right-aligned
16px apart (Figma 2601:39014's `action-frame`). Pass `TopNavIconButton`s with `variant="outline"`
and an `AccountPill`.

`banner` holds a status, such as a running transaction, in the room the actions leave. It sits left
of the actions, 16px clear of them, and shrinks first, so it never covers them. Its content is
centered in that room and starts at the bar's top edge (above the bar's top padding), so a tab can
hang from the top of the window; with no `leading` the room runs from 24px inside the bar's start
edge. Once even its minimum width (its content's min-content, capped at the bar's width) no longer
fits beside the actions, it moves to its own line under them and the bar grows, pushing the page
down. Give the banner a min-content of what must stay readable, such as its title, and let the rest
shrink. While the banner has its own line the bar carries `zkm-top-bar--banner-wrapped`, so the
banner can restyle for a line of its own, such as rounding the corners a top-hung tab squares.

`leading` holds what starts the bar, such as a `SearchField` on a phone. At phone width
(`--breakpoint-phone`) the bar tightens to 16px padding and 12px gaps, `leading` takes the free
width, and the `AccountPill` shows only its avatar.

With `leadingGrows` and no `banner`, `leading` takes all the room the actions leave, 16px clear of
them. Once its minimum width (its content's min-content) no longer fits beside the actions, it moves
to its own full-width line under them and the bar grows, pushing the page down. Give its content a
`min-width` of what must stay readable on one line.
