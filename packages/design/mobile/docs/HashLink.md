---
category: Buttons
---
A transaction's hash that opens it in the explorer, the web wallet's `.ww-txd__hash`: the hash cut to 12 characters in the middle, as the web's `truncateMiddle(hash, 12)` does (`0x1f3...0e5b` keeps the first 5 characters and the last 4), then the share-box icon. It is a link to VoiceOver and reaches 8 points beyond its edge.

As a `DetailRows` value it keeps working under VoiceOver: the row reads as a link and a double tap opens it.
