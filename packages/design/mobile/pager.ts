/**
 * The page dots' slide, as numbers: where a swipe takes the pages, how they resist past the first and
 * the last, and how much of each page shows. A page's place is its index, and `position` is the
 * page that shows, or a fraction between two while they slide. Each runs on the UI thread too.
 */

/** How fast a swipe must leave the finger to page, whatever its length, in points a second. */
export const PAGE_FLICK = 300

/** How far a slow swipe must take the pages to page, as a share of a page. */
export const PAGE_PULL = 0.35

/** The spring a slide settles on its page with: close to critical, so it lands with no bounce. */
export const PAGE_SPRING = { stiffness: 300, damping: 31, mass: 1 } as const

/** How hard the pages resist a swipe past the first or the last: 0 holds them, larger lets them go further. */
const STRETCH = 0.55

/**
 * The page a swipe settles on, from the page it began on, where it let go and how fast. A flick pages
 * one way or the other; a slow swipe pages once it has moved the pages past `PAGE_PULL`. It moves
 * one page at most, and never past the first or the last.
 * @param from The page the swipe began on.
 * @param position Where the finger left the pages, before any resistance.
 * @param velocityX The finger's speed as it let go, in points a second, positive to the right.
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
  const last = count - 1
  if (position < 0) return -stretch(-position)
  if (position > last) return last + stretch(position - last)
  return position
}

function stretch(over: number) {
  "worklet"
  return 1 - 1 / (over * STRETCH + 1)
}

/** How much of page `index` shows at `position`: all of it on its place, none a page away or more. */
export function pageShare(index: number, position: number) {
  "worklet"
  return Math.max(0, 1 - Math.abs(index - position))
}

/**
 * How much of page `index` shows while Reduce Motion fades `leaving` into `at`, `fade` of the
 * way from 0 to 1. A page that neither leaves nor comes shows none.
 */
export function fadeShare(index: number, at: number, leaving: number, fade: number) {
  "worklet"
  if (index === at) return at === leaving ? 1 : fade
  return index === leaving ? 1 - fade : 0
}

/**
 * The height of pages that slide at `position`: between the heights of the two pages it lies
 * between. A page not measured yet, at 0, takes the other one's.
 */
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
