---
category: Navigation
---

A side-navigation entry with sub-entries, such as Wallet over Payments and Requests (Figma
2841:724). The header is a 44px entry like `SideNavItem`: a 16px glyph, a 14px label and, 12px from
its end, a 12px chevron that points down while the sub-entries show and right while they are hidden.
The label is one button that calls `onSelect`; the chevron is a second button, named by
`toggleLabel`, that shows or hides the sub-entries and carries `aria-expanded`. The sub-entries sit
4px under the header and 4px apart (Leila, 23 Nov: closer than the frame's 12px).

The component holds its own open state. It starts open, and opens again whenever `selected` (the
header's page is current) or `childSelected` (a sub-entry's page is current) changes to true, so
navigating into the section reveals it. Between those changes the chevron always wins, whichever
page is current. To keep that state across a remount, hold it above the entry with
`useSideNavExpanded(selected, childSelected)`, which applies the same rules, and pass its value and
setter as `expanded` and `onExpandedChange`. Collapsed while `childSelected`, the header takes the
selected fill so the current page stays located; `aria-current="page"` stays with `selected` alone.

Pass `SideNavItem`s with `sub` as `children`; each carries its own indent. Select the sub-entry
whose page is current.

`collapsible={false}` drops the chevron and the open state: the header is a plain `SideNavItem` over
sub-entries that always show, with the same spacing. `toggleLabel` is then unused.
