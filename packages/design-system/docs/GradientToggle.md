---
category: Buttons
---

Pill on/off switch (64x28 track, 39x24 pill knob) whose track fills with the purple-to-cyan brand
gradient when on and white @ 10% when off. Controlled: pass `isOn` and handle `onChange`.
`ariaLabel` names the switch when it ends a row whose label is not tied to it, as in a compact
`MenuList`.

Use as the trailing control in settings rows (Face ID, notifications, privacy options). Pairs with
`SettingsRow`, or goes in a compact `MenuListRow`'s `control` slot.
