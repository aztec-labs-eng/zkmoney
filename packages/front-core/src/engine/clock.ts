import { memoryStore, type ReadonlyStore } from "./store"

/**
 * Wall time in ms, floored to `periodMs` and ticking only while something reads it, so selectors
 * take `now` as an input instead of running timers of their own. A reading lags by at most one
 * period. Given `shown`, it also stops while the page is hidden and ticks at once on its return.
 */
export function createClock(
  periodMs: number,
  now: () => number = Date.now,
  shown?: ReadonlyStore<boolean>,
): ReadonlyStore<number> {
  const at = () => Math.floor(now() / periodMs) * periodMs
  const store = memoryStore(at())
  let readers = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let offShown: (() => void) | undefined
  const tick = () => {
    clearTimeout(timer)
    store.set(at())
    if (shown && !shown.get()) return
    timer = setTimeout(tick, periodMs - (now() % periodMs))
  }
  return {
    get() {
      if (readers === 0) store.set(at())
      return store.get()
    },
    subscribe(listener) {
      const off = store.subscribe(listener)
      if (readers++ === 0) {
        tick()
        offShown = shown?.subscribe(tick)
      }
      let done = false
      return () => {
        if (done) return
        done = true
        off()
        if (--readers > 0) return
        clearTimeout(timer)
        offShown?.()
      }
    },
  }
}
