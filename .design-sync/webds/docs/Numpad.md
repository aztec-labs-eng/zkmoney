---
category: Payments
---
4x3 amount-entry numpad (digits with phone-keypad letter subtitles, "," decimal key, backspace) that writes into an amount string. Input rules are built in: leading-zero replacement, `maxDecimals` (default 2), `maxDigits` (default 10), backspace collapsing to "0".

Constrain it to roughly phone width (about 320px) under the amount display; pair with `AmountChipRow` for quick-fill values and `formatDisplayAmount` for the readout.
