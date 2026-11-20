---
category: Navigation
---
A side-navigation entry with sub-entries, such as Wallet over Payments and Requests: a 46px header with a 20px glyph, a 16px label and a chevron. The label is one button that calls `onSelect`; the chevron is a second button, named by `toggleLabel`, that shows or hides the sub-entries and carries `aria-expanded`.

The component holds its own open state. It starts open, and opens again whenever `selected` (the header's page is current) or `childSelected` (a sub-entry's page is current) changes to true, so navigating into the section reveals it. Between those changes the chevron always wins, whichever page is current. To keep that state across a remount, such as the shell swapping its rail for a phone drawer, hold it above the entry with `useSideNavExpanded(selected, childSelected)`, which applies the same rules, and pass its value and setter as `expanded` and `onExpandedChange`. Collapsed while `childSelected`, the header takes the selected fill so the current page stays located; `aria-current="page"` stays with `selected` alone.

Pass `SideNavItem`s as `children`, indented 24px under the header; select the sub-entry whose page is current.

`collapsible={false}` (Figma 2841:1344) drops the chevron and the open state: the header is a plain `SideNavItem`, 12px above the sub-entries, which always show. Pass `sub` on each sub-entry there; it carries its own indent. `toggleLabel` is then unused. The header takes the selected fill only for its own page.
