---
title: Modal
category: Sheets & Modals
---
Overlay dialog: a blurred dark backdrop with a centered card on the sheet surface
(`--surface-sheet`, 32px radius). Under 640px it presents as a bottom sheet sliding up from the
edge. Clicking the backdrop or pressing Escape closes it; pass `title` for the standard header with
a top-right close button, or `hideClose` to drop the button (backdrop click still closes). `width`
sets the card width in px (default 520), always clamped to the viewport.

Content is unopinionated: compose `TextField`, `SettingsRow`, `ChoiceCardGroup`, buttons, or
anything else inside. There is no portal, so mount it outside ancestors with CSS transforms. Use
`Modal` for focused interruptions (pickers, overrides, confirmations that need form input); use the
`ConfirmationSheetShell` family when the content is a payment confirmation.
