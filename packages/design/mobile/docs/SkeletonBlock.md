---
category: Status & Feedback
---
The web design system's `SkeletonBlock`: a placeholder block sized like the value it stands in for, `width` by `height`, with corners of `radius` (default `radius[8]`). A radius of half the height makes a pill, and on a square block a circle. It fills with `color.control`, as the app's placeholders always have; the web's fills with `--surface-card`. Put it inside a `Shimmer`, whose light crosses it.
