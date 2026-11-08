import { liveStore } from "./liveStore"
import type { ReadonlyStore } from "./store"

/**
 * Wall time in ms, floored to `periodMs` and ticking only while something reads it, so selectors
 * take `now` as an input instead of running timers of their own. A reading lags by at most one
 * period.
 */
export function createClock(periodMs: number, now: () => number = Date.now): ReadonlyStore<number> {
  const at = () => Math.floor(now() / periodMs) * periodMs
  let ticking = false
  const ticks = liveStore(at(), {
    whileSubscribed(set) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const tick = () => {
        set(at())
        timer = setTimeout(tick, periodMs - (now() % periodMs))
      }
      ticking = true
      tick()
      return () => {
        ticking = false
        clearTimeout(timer)
      }
    },
  })
  return { get: () => (ticking ? ticks.get() : at()), subscribe: ticks.subscribe }
}
