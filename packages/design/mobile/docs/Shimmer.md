---
category: Status & Feedback
---
The web design system's `Shimmer`: while `active` (default), one soft light sweeps across every `SkeletonBlock` inside it, and only across the blocks. The light is half the Shimmer's width, in `color.shimmer`, clear at its sides. It crosses from off the Shimmer's left side to off its right in `motion.shimmerSweep`, eased like CSS's `ease-in-out`, then rests out of sight for `motion.shimmerRest` and crosses again. It moves on the native driver, so it keeps moving while JavaScript is busy.

Wrap the frame of the real thing, such as an activity row, and put `SkeletonBlock`s where its values go, so nothing moves when the data arrives. Each block places the light against the Shimmer, so blocks side by side see one light cross them. With Reduce Motion on, or `active={false}`, the blocks hold still. The light stops when the Shimmer unmounts, so a `CrossFade` stops it once the content has faded in.
