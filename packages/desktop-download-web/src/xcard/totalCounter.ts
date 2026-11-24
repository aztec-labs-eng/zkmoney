/**
 * What the total does on each read: the first value rolls in, a higher one rolls up, and a lower or
 * equal one is ignored. The source only ever adds, so a lower read is a glitch, and the card never
 * counts down.
 */

export interface Shown {
  dollars: number
  count: number
}

export type TotalMove =
  | { kind: "first"; to: Shown }
  | { kind: "up"; from: Shown; to: Shown; added: number; milestone?: Milestone }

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
  return {
    shown: () => shown,
    read(next: Shown): TotalMove | undefined {
      if (!shown) {
        shown = next
        return { kind: "first", to: next }
      }
      const from = shown
      if (next.dollars < from.dollars) return undefined
      if (next.dollars === from.dollars && next.count <= from.count) return undefined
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
