---
category: Payments
---
One option of a single choice, drawn as a card with its title and a radio, such as a withdrawal's Fast and Standard speeds. The picked card gets the action color's rim and a filled radio. Lines under the title, such as a time and a fee, come in as children. Cards in a row share its width equally, so the view around them sets `flexDirection: "row"` and `accessibilityRole="radiogroup"`.

A disabled card dims unless it is the picked one, and a press on it does nothing. VoiceOver reads each card as a radio with `label`, or its title, and whether it is picked, disabled or waiting.
