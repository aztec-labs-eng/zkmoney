/**
 * What the total does on each read: the first value rolls in, a higher one rolls up, and a lower one
 * is taken for an RPC glitch until a second read in a row agrees, when it shows without motion. It
 * never moves down on its own.
 */

export interface Shown {
  dollars: number
  count: number
}

export type TotalMove =
  | { kind: "first"; to: Shown }
  | { kind: "up"; from: Shown; to: Shown; added: number; milestone?: Milestone }
  | { kind: "settle"; to: Shown }

export interface Milestone {
  /** The round amount passed. */
  dollars: number
  /** A $10,000 mark: a bigger burst. */
  big: boolean
}

const STEP = 1_000
const BIG_STEP = 10_000

/** The highest round $1,000 that `to` reached and `from` had not, if any. */
export function milestoneBetween(from: number, to: number): Milestone | undefined {
  const passed = Math.floor(to / STEP) * STEP
  if (passed <= from || passed === 0) return undefined
  return { dollars: passed, big: Math.floor(to / BIG_STEP) > Math.floor(from / BIG_STEP) }
}

export function totalCounter() {
  let shown: Shown | undefined
  let lower: Shown | undefined
  return {
    shown: () => shown,
    read(next: Shown): TotalMove | undefined {
      if (!shown) {
        shown = next
        return { kind: "first", to: next }
      }
      const from = shown
      if (
        next.dollars < from.dollars ||
        (next.dollars === from.dollars && next.count < from.count)
      ) {
        const agreed = lower?.dollars === next.dollars && lower.count === next.count
        lower = agreed ? undefined : next
        if (!agreed) return undefined
        shown = next
        return { kind: "settle", to: next }
      }
      lower = undefined
      if (next.dollars === from.dollars && next.count === from.count) return undefined
      shown = next
      return {
        kind: "up",
        from,
        to: next,
        added: next.dollars - from.dollars,
        milestone: milestoneBetween(from.dollars, next.dollars),
      }
    },
  }
}
