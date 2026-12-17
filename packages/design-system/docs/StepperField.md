---
category: Forms
---

A labeled amount with minus and plus buttons, as the earnings calculator's "Start with" and "Add
every month". It is a `TextField`: the same label, box, resting edge and focus ring as every other
input. The ring shows only while the figure has focus to be typed in; pressing minus or plus leaves
the box without it. Inside the box the figure sits at 20px in the display face, typed into directly,
with two 40px round buttons after it. `decrementLabel` and `incrementLabel` name the buttons;
`atMinimum` disables minus, as at zero.

The field shows `value` as the caller formats it and hands back what was typed through `onChange`;
the caller parses it, steps it on `onDecrement` and `onIncrement`, and may reformat it `onBlur`.

Use it for a figure a person nudges up and down to explore, not for an amount they will move: that
is `TransferAmountCard` or the flow's own amount input.

`StepButton` is one of those round buttons on its own, at 8% ink, for a count stepped elsewhere, as
Split a bill's "How many people". Without `onClick` it draws the same circle as a row's leading
glyph, as the plus beside "Add a name or @tag". `size="sm"` is the 32px circle of a form's list, as
Split a bill's; the calculator keeps the 40px default. The glyph is drawn with a 1.67px stroke, 20px
in the 40px circle and 18px in the 32px one.
