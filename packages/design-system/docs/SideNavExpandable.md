---
category: Navigation
---
A side-navigation entry with sub-entries, such as Wallet over Payments and Requests: a 46px header with a 20px glyph, a 16px label and a chevron. The label is one button that calls `onSelect`; the chevron is a second button, named by `toggleLabel`, that calls `onToggle` and carries `aria-expanded`. The component holds no state, so the owner decides when it opens.

Pass `SideNavItem`s as `children`; while `expanded` they show under the header, indented 24px. `selected` fills the header and marks its label `aria-current="page"`; select a sub-entry instead when one of its pages is current.
