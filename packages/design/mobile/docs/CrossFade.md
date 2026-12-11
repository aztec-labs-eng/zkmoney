---
category: Status & Feedback
---
Swaps a placeholder for the content it stands in for: it shows `placeholder` until `ready`, then fades the placeholder out over the content as the content fades in, in `motion.crossFade`. Accounts and Wallet use it for the figures and the activity rows that a launch draws as skeletons before the account opens.

Content that is ready on the first frame shows at once, so a page that opens again does not fade. With Reduce Motion on, the swap is immediate. The placeholder lies over the content while it fades, so give the two the same layout. The content stays mounted where it faded in, so a light or other state inside it carries on past the fade.
