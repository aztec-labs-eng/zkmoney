---
category: Navigation
---

The round back button before a page's title, as Figma draws it on "Requests from non-contacts" for a
desktop (586:37217) and a phone (2637:51110): a 40px disc in `--surface-faint` with a 1px
`--border-card` ring and a 16px chevron in the secondary text color. It is the same at every width.
Give it a `label` for screen readers, such as "Back".

`PageHeader`'s `back` draws it. A page with its own header row, such as a contact's thread, places
it directly. Sheets and flow cards keep their corner discs, which draw the same chevron.
