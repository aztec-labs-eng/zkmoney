---
category: Rows & Lists
---
The tile of label and value rows that a review shows before Confirm and a transaction's detail sheet shows. Each row is a `DetailRow`, which a screen can also show on its own. Labels sit at the start in the secondary color, values at the end in the primary color, and a long value wraps.

A row is `[label, value]` for words, or `{ label, value, spoken }` for a node such as a `StatusBadge` or a `HashLink`, which shows as given. `"divider"` draws a hairline between groups of rows.

VoiceOver and TalkBack read each row as "label, value", or "label, spoken" for a node, and skip what the node holds. A row whose value is a `HashLink` reads as a link, and a double tap opens it. TalkBack can also reach the `HashLink` itself.
