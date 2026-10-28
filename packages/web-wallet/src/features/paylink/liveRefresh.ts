/**
 * Keeps a screen's data fresh without stacking work: one refresh in flight at a time (a trigger
 * that lands mid-refresh queues exactly one more), polling only while the page is visible, an
 * immediate refresh on return to visibility, plus any push triggers (store subscriptions).
 */
export interface LiveRefresherDeps {
  refresh: () => Promise<void>
  intervalMs: number
  isVisible: () => boolean
  /** Subscribe to visibility changes; returns unsubscribe. */
  onVisibilityChange: (listener: () => void) => () => void
  /** Push triggers (e.g. a store's subscribe); each returns its unsubscribe. */
  subscribe?: Array<(listener: () => void) => () => void>
  setInterval?: typeof globalThis.setInterval
  clearInterval?: typeof globalThis.clearInterval
}

export interface LiveRefresher {
  start(): void
  stop(): void
  /** Guarded manual trigger. */
  trigger(): void
}

export function createLiveRefresher(deps: LiveRefresherDeps): LiveRefresher {
  const setI = deps.setInterval ?? globalThis.setInterval.bind(globalThis)
  const clearI = deps.clearInterval ?? globalThis.clearInterval.bind(globalThis)
  let running = false
  let inFlight = false
  let queued = false
  let timer: ReturnType<typeof setInterval> | undefined
  let unsubscribes: Array<() => void> = []

  const run = async () => {
    if (!running) return
    if (inFlight) {
      queued = true
      return
    }
    inFlight = true
    try {
      await deps.refresh()
    } catch {
      // The refresh reports its own failure state; polling continues.
    } finally {
      inFlight = false
    }
    if (queued && running) {
      queued = false
      void run()
    }
  }

  const stopTimer = () => {
    if (timer !== undefined) clearI(timer)
    timer = undefined
  }
  const startTimer = () => {
    stopTimer()
    timer = setI(() => void run(), deps.intervalMs)
  }
  const onVisibility = () => {
    if (!running) return
    if (deps.isVisible()) {
      void run()
      startTimer()
    } else {
      stopTimer()
    }
  }

  return {
    start() {
      if (running) return
      running = true
      unsubscribes = [
        deps.onVisibilityChange(onVisibility),
        ...(deps.subscribe ?? []).map((sub) => sub(() => void run())),
      ]
      if (deps.isVisible()) startTimer()
    },
    stop() {
      running = false
      queued = false
      stopTimer()
      for (const u of unsubscribes) u()
      unsubscribes = []
    },
    trigger() {
      void run()
    },
  }
}
