// The segmented control's pill as numbers, on the UI thread too. `position` is the segment the pill
// stands on, or a fraction between two while it slides.

/** The spring the pill slides with: close to critical, so only a flick takes it past its segment. */
export const PILL_SPRING = { stiffness: 380, damping: 36, mass: 1 } as const

/** `position`, or the nearest on a track of `count` segments: never past the first or the last. */
export function onTrack(position: number, count: number) {
  "worklet"
  return Math.min(count - 1, Math.max(0, position))
}

/** Where a finger at `x` holds the pill on `count` segments that share `width`: centered under it. */
export function pillUnder(x: number, width: number, count: number) {
  "worklet"
  return onTrack((x / width) * count - 0.5, count)
}

/** The segment a pill at `position` picks: the one it covers most of. */
export function segmentAt(position: number) {
  "worklet"
  return Math.round(position)
}
