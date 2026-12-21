---
category: Navigation
---

A menu that drops 8px below its trigger, aligned to the trigger's end edge, or to its start edge
with `align="start"`: a `zkm-menu-surface` card (`--surface-menu`, a `--border-solid` outline,
`--shadow-menu`), which clips its items to its rounded corners, and 44px items that run to its
edges, so a hovered item's highlight fills the menu's width, each a 16px glyph and a 14px label like
a `SideNavItem`. Wrap the trigger in it as `children` and give the trigger the menu's `id`
(`AccountPill` takes `menu`).

It is controlled: pass `open` and `onClose`. Opening moves focus to the first item; the arrow keys
move between items; Escape closes it and returns focus to the trigger; a press outside, Tab, or
picking an item closes it. Picking an item closes the menu before its `onSelect` runs.

An item with `tone: "danger"` is drawn in `--accent-pink`, as "Delete contact". `DropdownMenuList`
renders the same items as a plain list, for the bottom sheet that offers the same choices on a
phone; its `onPick` runs before the item's `onSelect`, so the sheet can close first.

Use it for the account menu (Settings, Log out): under the desktop account pill, and with
`align="start"` under the phone's account button at the start of the top bar. Use it too for a
contact's more-options menu (Edit name, Delete contact). For a full-screen list of destinations on a
phone, use the `SideNav` drawer.
