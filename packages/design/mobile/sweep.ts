/**
 * A Shimmer's light over one cycle of `sweep + rest` ms, as an easing that takes and gives a share of
 * the cycle: it crosses along `curve` for `sweep` ms, then rests off the far side for `rest` ms.
 */
export function sweepThenRest(curve: (t: number) => number, sweep: number, rest: number) {
  const crossing = sweep / (sweep + rest)
  return (t: number) => (t < crossing ? curve(t / crossing) : 1)
}

/**
 * The light's width and its travel for a Shimmer `width` wide, the light `share` of that: it starts
 * fully off the Shimmer's left side and ends fully off its right.
 */
export function lightPath(width: number, share: number) {
  const light = width * share
  return { width: light, from: -light, to: width }
}

/**
 * A light drawn in `count` even steps across its width, as the opacity of each step: the light's at
 * that step's middle, so it is nearly clear at its sides and nearly full at its middle, as a CSS
 * gradient from clear to a color and back. React Native draws no gradient through glyphs, so
 * GlyphShimmer draws its light this way.
 */
export function lightSteps(count: number) {
  return Array.from({ length: count }, (_, step) => 1 - Math.abs((2 * step + 1) / count - 1))
}

/**
 * `lightPath` for a light drawn in `count` steps, each a whole number of the phone's pixels at
 * `scale`, so the steps meet without a seam and their copies of the figure sit on it once React
 * Native rounds their layout to the pixel grid. The light is then about `share` of the width.
 */
export function steppedLightPath(width: number, share: number, count: number, scale: number) {
  const step = Math.round((width * share * scale) / count) / scale
  const light = step * count
  return { step, width: light, from: -light, to: width }
}
