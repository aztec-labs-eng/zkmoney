---
category: Forms
---

A labeled amount with minus and plus buttons beside it, as the earnings calculator's "Start with"
and "Add every month". The `label` (14px, secondary) sits over a `--radius-16` field: the figure at
20px on the left, typed into directly, and two 40px round buttons on the right. `decrementLabel` and
`incrementLabel` name the buttons; `atMinimum` disables minus, as at zero.

The field shows `value` as the caller formats it and hands back what was typed through `onChange`;
the caller parses it, steps it on `onDecrement` and `onIncrement`, and may reformat it `onBlur`.

Use it for a figure a person nudges up and down to explore, not for an amount they will move: that
is `TransferAmountCard` or the flow's own amount input.
