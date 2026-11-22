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
