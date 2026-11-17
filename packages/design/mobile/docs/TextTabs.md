---
category: Navigation
---
A switch between views of one list, in words alone: Home's "Transactions | Pending", the web wallet's `.homeTxnsTabs`. Each label is 16 points, 20 points apart. The one on is semibold in the primary color, the rest regular in the secondary color. VoiceOver reads the row as tabs and the one on as selected.

The screen owns which one is on: `value` is its key, and `onChange` gets the key of the one pressed.
