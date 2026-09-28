// The reorg monitor the notifications mount runs, reachable by the session shutdown.
import type { ReorgMonitor } from "@obsidion/front-core"

let current: ReorgMonitor | undefined
/** Disposals whose pass is still finishing; the shutdown waits for these too. */
const disposing = new Set<Promise<void>>()
/** Set by the shutdown: a monitor registered from then on is disposed at once. */
let closed = false

export function registerReorgMonitor(monitor: ReorgMonitor): void {
  if (closed) {
    dispose(monitor).catch(() => {})
    return
  }
  current = monitor
}

function dispose(monitor: ReorgMonitor): Promise<void> {
  const done: Promise<void> = monitor.dispose().finally(() => disposing.delete(done))
  disposing.add(done)
  return done
}

/** Dispose a monitor its mount is done with; the pass in flight finishes in the background. */
export function retireReorgMonitor(monitor: ReorgMonitor): void {
  if (current === monitor) current = undefined
  dispose(monitor).catch(() => {})
}

/** Dispose the running reorg monitor, if any, and resolve once every pass in flight has finished. */
export async function disposeReorgMonitor(): Promise<void> {
  closed = true
  const monitor = current
  current = undefined
  if (monitor) dispose(monitor).catch(() => {})
  await Promise.all([...disposing])
}
