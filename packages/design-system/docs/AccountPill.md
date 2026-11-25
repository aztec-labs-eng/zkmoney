---
category: Navigation
---

The signed-in account in the `TopBar`: a 40px capsule with a 32px `avatar` (pass
`GradientInitialAvatar size={32}`), the `name` over a muted `domain` such as ".zk.money", and an
optional down `chevron` when it opens a menu. `ariaLabel` names the button. Inside a `TopBar` at
phone width it shows only the avatar.

Without an `avatar` it is the plain pill of the desktop top bar: a 12px-radius capsule on
`--surface-icon` with a `--border-strong` outline that reads "name.domain" on one line, the name in
the primary color and the domain muted. It keeps its text at every width.

When the pill opens a menu, set `menu` to whether it is open and the menu's id, which adds
`aria-haspopup`, `aria-expanded` and `aria-controls` and turns the chevron up while the menu is
open, and wrap it in a `DropdownMenu`.
