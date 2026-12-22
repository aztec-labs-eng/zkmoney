---
category: Payments
---
The app's counterpart of the web design system's `TextField`: a label over a tile that holds the input, and an optional error under it. `aside` sits at the other end of the label, such as "Available: $25.75". `trailing` sits in the tile after the text, such as a currency pill, and `leading` before it, such as "$".

`pill` is the redesign's capsule with no label over it, such as the note under an amount; VoiceOver still reads the label. The tile's rim turns blue with focus and pink with an error. The error shows under it after the alert glyph, and VoiceOver reads it out as it appears.

`multiline` lets the text wrap onto more lines, such as payment details, and its return key starts a new line. Otherwise the keyboard's return key reads Done. A number pad, such as the decimal pad an amount asks for, has no return key, so the field gives it none: on iOS that would add a bar with a Done button over the keys. A tap outside the field puts the keyboard away.
