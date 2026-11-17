---
category: Rows & Lists
---
A transaction's card in a feed, the web design system's `ActivityListRow`: the avatar, the counterparty over the timestamp, and the amount over an optional `StatusBadge`. A long counterparty ends in an ellipsis. An amount that starts with "+" is a credit and shows green.

`avatar` is `{ name }` for a person's `Avatar`, or `{ icon }` for a 20-point white icon on the brand gradient disc, such as a deposit's or a paylink's.

With `onPress` the top of the card is a button, read with `accessibilityLabel`; without it the top is one VoiceOver element. `actions` sit under the top in a row of equal 38-point capsules, each with an optional leading icon: `neutral` (the default) is the translucent capsule, `gradient` the brand one. A label stays on one line, where the web moves a long one to its own line.
