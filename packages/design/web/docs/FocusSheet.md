---
category: Sheets & Modals
---

Body of a sheet built around one thing, as the Pay sheet is built around its amount (Paper b261L).
From the top: a row with the back and close controls, the title with an optional `description` under
it, the `focus` box, any `children` (a notice, an error), then the `actions` stacked 12px apart.
Parts sit 24px apart. The title sits below the controls' row, not on it.

The focus box is a rounded box in the sheet card fill (`--surface-sheet-card`, Paper p-Q-5 1FSU-5) that centers what it holds. `FocusAmount` fills it with a
large amount and a quiet `caption`, such as the balance. Pass any other node for a different
subject.

`plainFocus` drops the box, so the amount sits on the sheet itself, as the Payment request sheet draws it (Figma 2637:49539). `actionsRow` puts the buttons side by side, sharing the width, and `footer` adds a quiet centered line under them, such as what the main action also does.

The sheet is transparent: the host dialog draws the card and its padding, and on phones docks it as
the bottom sheet. Leave out `onBack` and `onClose` for a sheet with no controls' row.
