/**
 * The browser's clocks. The Page's `now` is `wallNow`; code that runs before the Page exists reads
 * these directly, and everything after boot reads the Page.
 */

/** Wall time, in unix ms. */
export const wallNow = (): number => Date.now()

/** Milliseconds since the page started loading, for timing a span. */
export const sinceLoad = (): number => performance.now()
