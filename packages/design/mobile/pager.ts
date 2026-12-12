// The page dots' slide as numbers, on the UI thread too. `position` is the page that shows, or a
// fraction between two while they slide.

/** How fast a swipe must leave the finger to page, whatever its length, in points a second. */
export const PAGE_FLICK = 300

/** How far a slow swipe must take the pages to page, as a share of a page. */
export const PAGE_PULL = 0.35

/** The spring a slide settles on its page with: close to critical, so it lands with no bounce. */
export const PAGE_SPRING = { stiffness: 300, damping: 31, mass: 1 } as const

/** How hard the pages resist a swipe past the first or the last: 0 holds them, larger lets them go further. */
const STRETCH = 0.55

/**
 * The page a swipe from page `from` settles on, let go at `position` at `velocityX` points a second:
 * a flick pages, a slow swipe pages past `PAGE_PULL`, one page at most and never past either end.
 */
export function pageTarget(from: number, position: number, velocityX: number, count: number) {
  "worklet"
  const moved = position - from
  const step =
    Math.abs(velocityX) >= PAGE_FLICK
      ? -Math.sign(velocityX)
      : Math.abs(moved) >= PAGE_PULL
      ? Math.sign(moved)
      : 0
  return Math.min(count - 1, Math.max(0, from + step))
}

/** Where the pages stand for a finger at `position`: with it between the first and the last, and short of it past them. */
export function rubberBand(position: number, count: number) {
  "worklet"
  // It calls no other worklet: a worklet's closure takes the ones it calls where it is defined, so a
  // worklet defined further down would be missing on the UI thread.
  const edge = Math.min(count - 1, Math.max(0, position))
  const over = Math.abs(position - edge)
  return edge + Math.sign(position - edge) * (1 - 1 / (over * STRETCH + 1))
}

/** How much of page `index` shows at `position`: all of it on its place, none a page away or more. */
export function pageShare(index: number, position: number) {
  "worklet"
  return Math.max(0, 1 - Math.abs(index - position))
}

/** How much of page `index` shows while Reduce Motion fades `leaving` into `at`, `fade` of the way. */
export function fadeShare(index: number, at: number, leaving: number, fade: number) {
  "worklet"
  if (index === at) return at === leaving ? 1 : fade
  return index === leaving ? 1 - fade : 0
}

/** The strip's height at `position`, between its two pages'. A page not measured yet, at 0, takes the other's. */
export function stripHeight(heights: readonly number[], position: number) {
  "worklet"
  const last = heights.length - 1
  const at = Math.min(last, Math.max(0, position))
  const below = Math.floor(at)
  const above = Math.min(last, below + 1)
  const low = heights[below] || heights[above] || 0
  const high = heights[above] || low
  return low + (high - low) * (at - below)
}

/**
 * The height the slide gives the strip at `position`: none until every page has its height, while the
 * page that shows sizes the strip by itself, then the height between the two pages it stands between.
 */
export function slideHeight(heights: readonly number[], position: number) {
  "worklet"
  // stripHeight is defined above, so this worklet's closure holds it.
  return heights.every((height) => height > 0) ? stripHeight(heights, position) : undefined
}
