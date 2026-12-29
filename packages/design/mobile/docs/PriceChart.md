---
category: Payments
---
A price over time, as the web's Invest chart draws it: a line with a fade under it, in the credit color when the price rose, the bad color when it fell and the secondary color when it held. It fills its container's width at 180 points high.

A finger on the chart marks the nearest price with a hairline and a dot and hands its index to `onPoint`. Lifting the finger hands `undefined`, so the screen shows the live price again. VoiceOver and TalkBack read it as a slider named by `label`, which swipes step through the prices, and read `pointText` as its value.
