---
category: Rows & Lists
---
The bordered card of label and value rows that a review shows before Confirm and a transaction's detail sheet shows, the web wallet's `.ww-txd__card`. Each row is a `DetailRow`, the app's counterpart of the web design system's `ConfirmationSheetDetailRow`, which a screen can also show on its own. Labels sit at the start in the secondary color, values at the end in white, and a long value wraps.

A row is `[label, value]` for words, or `{ label, value, spoken }` for a node such as a `StatusBadge` or a `HashLink`, which shows as given. `"divider"` draws the web's hairline between groups of rows.

VoiceOver reads each row as "label, value", or "label, spoken" for a node. A row whose value is a `HashLink` reads as a link, and a double tap opens it.
