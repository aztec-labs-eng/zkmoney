import { useEffect, useState, useSyncExternalStore } from "react"
import { createExternalState } from "./externalState"

/** The one in-flight private submission (prepare → prove → submit). Feeds the shell's proving banner. */
export interface ProvingRun {
  /** Status line, e.g. "Preparing withdrawal..." — the only thing that varies between flows. */
  label: string
  /** Route of the running flow; the banner's "Open" navigates here. */
  route: string
  startedAt: number
}

const activeRun = createExternalState<ProvingRun | null>(null)

export function startProvingRun(label: string, route: string): void {
  activeRun.set({ label, route, startedAt: Date.now() })
}

export function stopProvingRun(): void {
  activeRun.set(null)
}

/**
 * Browser proving emits no progress events, so the percentage is synthesized: an exponential ease
 * toward 95% over roughly two minutes. It never claims completion — the flow ending removes the run.
 */
export function provingPercent(run: ProvingRun, now: number): number {
  const elapsedSec = Math.max(0, now - run.startedAt) / 1000
  return Math.min(95, Math.max(1, Math.round(100 * (1 - Math.exp(-elapsedSec / 45)))))
}

export function useProvingRun(): { run: ProvingRun | null; percent: number } {
  const run = useSyncExternalStore(activeRun.subscribe, activeRun.get)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!run) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [run])
  return { run, percent: run ? provingPercent(run, now) : 0 }
}
