---
category: Navigation
---

The shell's side navigation: a `<nav>` named by `ariaLabel` that stacks the `brand` row, the
`search` slot (a `SearchField`), a rule, the entries passed as `children`, and then `bottom` and
`footer` pushed to the foot of the column. Sections sit 16px apart and entries 12px apart.

Compose the entries from `SideNavItem`, `SideNavGroupLabel` (a muted heading over a group; it has no
story of its own and shows in `WithGroupLabel`) and `SideNavExpandable`. Put Activity and Contacts
in `bottom` and a `SideNavFooterCard` in `footer`.

`variant="rail"` (the default) is the `--shell-nav-width` column with a right edge in
`--border-panel`; it fills its parent's height, and on a short window the entries and the bottom
group scroll together as one column under the brand and search, so the entries keep their full
height and the bottom group gives way first. `variant="drawer"` fills a phone dialog's width and
drops the edge.
