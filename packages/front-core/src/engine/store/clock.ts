import { liveStore } from "./liveStore"
import type { ReadonlyStore } from "./store"

export function createClock(
  periodMs: number,
  now: () => number,
  visible?: ReadonlyStore<boolean>,
): ReadonlyStore<number> {
  const at = () => Math.floor(now() / periodMs) * periodMs
  let ticking = false
  const ticks = liveStore(at(), {
    whileSubscribed(set) {
      let timer: ReturnType<typeof setTimeout> | undefined
      let running = true
      const tick = () => {
        clearTimeout(timer)
        set(at())
        if (!running || (visible && !visible.get())) return
        timer = setTimeout(tick, periodMs - (now() % periodMs))
      }
      ticking = true
      tick()
      const offVisible = visible?.subscribe(tick)
      return () => {
        running = false
        ticking = false
        clearTimeout(timer)
        offVisible?.()
      }
    },
  })
  return { get: () => (ticking ? ticks.get() : at()), subscribe: ticks.subscribe }
}

export function clockPasses(
  clock: ReadonlyStore<number>,
  at: number,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (signal?.aborted) return resolve(false)
    let settled = false
    let off: (() => void) | undefined
    const end = (passed: boolean) => {
      if (settled) return
      settled = true
      off?.()
      signal?.removeEventListener("abort", aborted)
      resolve(passed)
    }
    const aborted = () => end(false)
    const check = () => {
      if (clock.get() >= at) end(true)
    }
    off = clock.subscribe(check)
    if (settled) return off()
    signal?.addEventListener("abort", aborted)
    check()
  })
}

export function lapTimer(now: () => number): () => number {
  let last = now()
  return () => {
    const at = now()
    const ms = Math.round(at - last)
    last = at
    return ms
  }
}
