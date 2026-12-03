---
category: Rows & Lists
---

Settings' rows on one tile, separated by hairlines, under the group's title when it has one. Each
row is a label at the start and, at the end, what its `kind` gives it: a read-only `value` in the
secondary color, which wraps when long; a `choice`, with a check on the one picked; a `switch`,
whose knob is gray while off, as the web's toggle has it, and white on the action color while on; or
a `link` out of the app, with an arrow.

A switch plays the toggle haptic on Android 14 and later, since iOS's switch plays its own.

A group whose rows are all choices is one choice: VoiceOver reads it as a radio group named by its
title, and each row as a radio button that is checked or not. A value row reads as "label, value", a
switch as its label, and a link as a link.
