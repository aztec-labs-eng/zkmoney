export interface Pace {
  gateMs(ms: number): number
  foreignMs(ms: number): number
  wait(ms: number, signal?: AbortSignal, since?: number): Promise<void>
  mark(): number
  after(ms: number, fn: () => void, since?: number): () => void
  every(ms: number, fn: () => unknown): () => void
  wake(): void
}

export interface PaceOptions {
  maxMs?: number
  signalled?: boolean
  foreignMaxMs?: number
  trace?: boolean
}

export function createPace(opts: PaceOptions = {}): Pace & { waiting(): string[] } {
  const { maxMs, signalled = false } = opts
  const traced = opts.trace ? new Map<() => void, string>() : undefined
  const sleepers = new Set<() => void>()
  let wakes = 0

  const gateMs = (ms: number) => {
    if (signalled) return 0
    return maxMs === undefined ? ms : Math.min(ms, maxMs)
  }

  const wait = (ms: number, signal?: AbortSignal, since?: number) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted || (since !== undefined && since !== wakes)) return resolve()
      const done = () => {
        clearTimeout(timer)
        sleepers.delete(done)
        traced?.delete(done)
        signal?.removeEventListener("abort", done)
        resolve()
      }
      const timer = signalled ? undefined : setTimeout(done, gateMs(ms))
      sleepers.add(done)
      traced?.set(done, new Error("poll waiting").stack ?? "")
      signal?.addEventListener("abort", done)
    })

  return {
    gateMs,
    foreignMs(ms) {
      const cap = signalled ? opts.foreignMaxMs : maxMs
      return cap === undefined ? ms : Math.max(1, Math.min(ms, cap))
    },
    wait,
    mark: () => wakes,
    after(ms, fn, since) {
      const cancelled = new AbortController()
      void wait(ms, cancelled.signal, since).then(() => {
        if (!cancelled.signal.aborted) fn()
      })
      return () => cancelled.abort()
    },
    every(ms, fn) {
      const stopped = new AbortController()
      void (async () => {
        let seen = wakes
        for (;;) {
          if (wakes === seen) await wait(ms, stopped.signal)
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
    },
    wake() {
      wakes++
      for (const done of [...sleepers]) done()
    },
    waiting: () => (traced ? [...traced.values()] : []),
  }
}
