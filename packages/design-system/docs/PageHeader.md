---
category: Navigation
---
A shell page's title row: an `<h1>` holding the 26px `title` and, beside it, an optional `currency` in the secondary color, as "Portfolio USD". `hideBalance` adds a 20px eye button after the heading (`eye-line` while amounts show, `eye-off` while hidden); it reports its state through `aria-pressed`, so pass a `label` that names the action. `trailing` sits at the far end of the row. `back` puts a 30px round back button before the title, an arrow on `--surface-segment-selected`, as New payment's; its `label` names it.

Use it once per page, as the first thing in the content column. Section titles under it use `SectionHeader`.
