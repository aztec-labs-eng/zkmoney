---
category: Status & Feedback
---
The web wallet's shimmer clipped to the glyphs (`.ww-home__balance-value--syncing`): while `active` (default), a figure that is shown but may still change sits at `opacity.shimmerBase`, and a light crosses its glyphs, and only its glyphs. The light is about `skeleton.glyphLight` of the figure's width, nearly clear at its sides and nearly the figure's own colors at its middle. It crosses from off the figure's left side to off its right in `motion.glyphShimmer`, at an even pace, and crosses again at once. It moves on the native driver, so it keeps moving while JavaScript is busy.

Wrap the figure's `Text`, where its parent centers or aligns it so the GlyphShimmer hugs the figure: the light crosses the GlyphShimmer's own width. React Native cannot clip a gradient to glyphs, so the light is the figure drawn again in 16 steps across it, each step clipped, a whole number of the phone's pixels wide, and less opaque towards the light's sides. Keep the figure to one line. With Reduce Motion on, the figure holds still, dimmed. With `active={false}` it shows as it is.

Wallet's balance uses it while the account may still be missing a deposit. The component says nothing to VoiceOver itself, so give the figure `accessibilityState={{ busy: true }}` while it shimmers, as the web gives it `aria-busy`.
