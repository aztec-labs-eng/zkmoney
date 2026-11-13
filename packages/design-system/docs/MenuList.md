---
category: Rows & Lists
---
A card of destinations: `MenuList` is a `<ul>` on `--surface-faint` with a `--border-card` outline and hairline dividers, and each `MenuListRow` is a 72px row with a 40px icon disc, a 16px title over a 13px subtitle, an optional trailing `value` and a chevron.

`leading` replaces the icon disc with any node of the same size, such as a contact's avatar or a holding's coin.

`onClick` makes the row a button with a hover fill and shows the chevron (`chevron` overrides that). `subtitleTone="positive"` colors the subtitle green, for what an account earns. `dimmed` is for a section that is not open yet: its labels drop to 60%, the chevron goes, and the row stops being interactive.

Use it for Portfolio's accounts and Payments' verbs. On a phone the title and subtitle end in an ellipsis rather than wrapping. For a list of holdings with yields use `HoldingRow`.
