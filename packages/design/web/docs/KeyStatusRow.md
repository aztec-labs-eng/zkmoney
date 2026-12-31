---
category: Sheets & Modals
---

One passkey on the account: a key in a gray circle, its name, where it lives, then a green tick when
`added`, a gold warning when `missing`, or no mark without a `status`, for a missing key the sheet
already warns about. Group rows in a `SheetCard` labeled "On this account".

`status="empty"` is a slot still to fill: a dashed violet circle with a plus replaces the key, and
the row has no mark. `action` puts a small violet button at the trailing edge, as "Add" on the
passkey-ready list's backup row (Paper "Multi-passkey flows", 30-0). A `detail` with a line break
shows on two lines.

Its title and subtitle take the row text tokens for a 36px avatar, `--row-36-*` in `styles.css`: a
14px title on an 18px line, a 2px gap and a 12px subtitle on a 16px line.
