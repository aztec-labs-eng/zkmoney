import { createPace } from "@obsidion/core/cadence"
import { memoryStore, queries, type QueryEntry } from "@obsidion/front-core/headless"

/**
 * Front-core's read of whether fees are above the ClaimFPC's cap, a query entry as `highFees` builds
 * it. Its loads answer `loads` in turn, the last one again and again: a value, a failure, or never.
 */
export function feeCap(...loads: (boolean | Error | "unanswered")[]): QueryEntry<boolean> {
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })
  let made = 0
  return query<[], boolean>("sponsoredFeeCap", {
    load: () => {
      const next = loads[Math.min(made++, loads.length - 1)]
      if (next === "unanswered") return new Promise<boolean>(() => {})
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    },
    poll: 60_000,
  })()
}
