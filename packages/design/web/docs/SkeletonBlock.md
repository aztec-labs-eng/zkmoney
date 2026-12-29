---
category: Status & Feedback
---

Placeholder block sized like the value it stands in for: `width`, `height` and `radius` (default 8).
A radius of half the height makes a pill, and on a square block a circle. It fills with
`--surface-strong` at `--skeleton-opacity` (0.35 dark, 0.5 light), which dims the Shimmer's light on
it too, so it shows on a card as well as on the page. Put it inside a `Shimmer`, whose light crosses
it: white at `--skeleton-shine-alpha` (0.1 dark, 0.5 light).
