---
title: ProgressBar
category: Status & Feedback
---
Horizontal progress track (6px, full radius) on the dark track surface. `value` is 0..1; the fill
animates width changes. `tone` picks the fill: `brand` (purple-cyan gradient, the default), `green`
for completed/success framing, `amber` for cautionary progress. Optional `label` (left) and
`sublabel` (right, secondary) sit above the track.

`indeterminate` replaces the fill with a sliding band for work without a known fraction (proving,
syncing). Use `ProgressBar` for operations with real progress to report; use `Spinner` for short
indeterminate waits inline in buttons and rows.
