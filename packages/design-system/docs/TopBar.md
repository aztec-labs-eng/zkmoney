---
category: Navigation
---
The shell's action bar above the content: `--shell-topbar-height` tall, its `children` right-aligned 24px apart. Pass `TopNavIconButton`s with `variant="outline"` and an `AccountPill`.

`leading` holds what starts the bar, such as a `SearchField` on a phone. At phone width (`--breakpoint-phone`) the bar tightens to 16px padding and 12px gaps, `leading` takes the free width, and the `AccountPill` shows only its avatar.
