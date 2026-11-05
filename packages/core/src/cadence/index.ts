/**
 * The pace of every wait on outside state: a chain read, a receipt, a service's answer. Each poll
 * names its own interval, a live network's cadence. The composition root may cap them all, or, where
 * state changes only when the environment says so (a test world), make every poll wait for that
 * environment's signal ({@link wakePolls}) with no timer at all. Backoffs, grace windows and the
 * clocks behind labels are not polls: they keep their own timers.
 */

let ceilingMs: number | undefined
/** Every poll waits for a wake; a timer never ends its wait. */
let signalled = false
/** The pace of a third-party loop that keeps its own timer (a viem client), which no wake reaches. */
let foreignCeilingMs: number | undefined
/** Each waiting poll's call site, kept only when asked for ({@link waitingPolls}). */
let traced: Map<() => void, string> | undefined
const sleepers = new Set<() => void>()
/** Counts wakes, so a poll that was running when one came runs again rather than missing it. */
let wakes = 0

/**
 * `maxMs` caps every poll's interval. `signalled` makes every poll wait for {@link wakePolls} instead, and then
 * `foreignMaxMs` caps the loops a wake cannot reach ({@link foreignPollMs}).
 */
export function configurePolling(opts: {
  maxMs?: number
  signalled?: boolean
  foreignMaxMs?: number
  /** Keep each waiting poll's call site, for {@link waitingPolls}. */
  trace?: boolean
}): void {
  ceilingMs = opts.maxMs
  signalled = opts.signalled ?? false
  foreignCeilingMs = opts.foreignMaxMs
  traced = opts.trace ? new Map() : undefined
}

/**
 * Where each poll waiting now was called from, when tracing: with signalled polls, a step that never comes is a
 * change nothing signalled, and these name what was waiting for it.
 */
export function waitingPolls(): string[] {
  return traced ? [...traced.values()] : []
}

/**
 * The least time a poll leaves before it asks again, for a gate stamped ahead (a record's next attempt): signalled
 * polls ask whenever woken, so 0.
 */
export function pollMs(ms: number): number {
  if (signalled) return 0
  return ceilingMs === undefined ? ms : Math.min(ms, ceilingMs)
}

/** The interval for a third-party loop that keeps its own timer, which no wake reaches: never 0. */
export function foreignPollMs(ms: number): number {
  const cap = signalled ? foreignCeilingMs : ceilingMs
  return cap === undefined ? ms : Math.max(1, Math.min(ms, cap))
}

/** Ends every poll's current wait now: whatever it watches may have changed. */
export function wakePolls(): void {
  wakes++
  for (const wake of [...sleepers]) wake()
}

/** One poll's wait: settles after {@link pollMs}(`ms`), on {@link wakePolls}, or when `signal` aborts. */
export function pollWait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      sleepers.delete(done)
      traced?.delete(done)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = signalled ? undefined : setTimeout(done, pollMs(ms))
    sleepers.add(done)
    traced?.set(done, new Error("poll waiting").stack ?? "")
    signal?.addEventListener("abort", done)
  })
}

/** How many wakes have come: a {@link pollAfter} given it as `since` runs at once if one came after. */
export function pollMark(): number {
  return wakes
}

/**
 * Runs `fn` once after {@link pollMs}(`ms`), or at once on {@link wakePolls}, or at once if a wake came after the
 * {@link pollMark} `since` (one that came while the caller was busy). Returns the cancel.
 */
export function pollAfter(ms: number, fn: () => void, since?: number): () => void {
  const cancelled = new AbortController()
  const missed = since !== undefined && since !== wakes
  void (missed ? Promise.resolve() : pollWait(ms, cancelled.signal)).then(() => {
    if (!cancelled.signal.aborted) fn()
  })
  return () => cancelled.abort()
}

/**
 * Runs `fn` every {@link pollMs}(`ms`), and at once on {@link wakePolls}. On a live network a run does not hold
 * back the next, as setInterval: a slow run overlaps the next one. Signalled polls run one at a time, the wait
 * starting once `fn` and the promise it returns settle, so a world that signals a change sees what the poll did with
 * it; a wake that came during a run starts the next one at once. A run's failure is reported as an uncaught error, as
 * setInterval would. Returns the stop.
 */
export function pollEvery(ms: number, fn: () => unknown): () => void {
  const stopped = new AbortController()
  void (async () => {
    let seen = wakes
    for (;;) {
      if (wakes === seen) await pollWait(ms, stopped.signal)
      if (stopped.signal.aborted) return
      seen = wakes
      const run = Promise.resolve()
        .then(fn)
        .catch((err: unknown) =>
          queueMicrotask(() => {
            throw err
          }),
        )
      if (signalled) await run
    }
  })()
  return () => stopped.abort()
}
