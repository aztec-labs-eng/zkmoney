---
category: Rows & Lists
---
One row of a list to pick one from, such as the names on a split link: the initial's disc, the name and an optional `detail` under it, the `value` at the end, such as an amount, then a radio. The picked row (`checked`) gets the action color's rim and a filled radio, as `ChoiceCard` does. The app marks the pick with the rim and the radio alone: the web also tints the picked row's initial, in colors design-core doesn't have. A disabled row dims unless it is the picked one, and a press on it does nothing.

A row with no `onPick` and no `action` is done, such as a share already paid: its tile gives way to a hairline rim, its disc and name dim, and its value, such as Paid, takes the good tone. `action` ends the row in a button of its own in place of the radio, such as an open place's Pay, and the row takes no press. `leading` replaces the initial's disc, such as an open place's link mark on a `control` disc.

VoiceOver reads a row to pick as a radio with its name, detail and value and whether it is picked, so the view around the rows sets `accessibilityRole="radiogroup"`. A done row reads as one element.
