---
category: Foundations
---
Text whose wording waits on a read, as the web wallet's `StableCopy`. It takes every wording in `variants` and shows the one at `shown`, and nothing while `shown` is undefined. Every wording takes the same place, so the box keeps the tallest one's height and nothing below it moves when the answer comes. Hidden wordings are hidden from VoiceOver too. `variant`, `tone` and `align` work as `Text`'s; `style` lays out the box.

`ListRow`'s `subtitle` and `NumberedStepRow`'s `body` take `{ variants, shown }` in place of a string, as the Send page's paylink line and the "What is a paylink?" sheet do while the page checks for a voucher.
