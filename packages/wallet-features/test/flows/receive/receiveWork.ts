/** Receive's code Task over memory codes, run by a runtime on the test's fake clock. */
import { afterEach, beforeEach, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import {
  createReceiveVisits,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
} from "@obsidion/front-core/headless"
import { later } from "../../../../front-core/test/engine/taskTable"
import { receiveCodeWork } from "../../../src/flows/receive/receiveCodeTask"
import type { ReadyAddress } from "../../../src/receive/receiveCode"
import { addr, harness } from "../../receive/codeHarness"

export const NOW = 1_800_000_000_000
const TODAY = Math.floor(NOW / 86_400_000)
export const at = (n: number): ReadyAddress => ({ address: addr(n), day: TODAY })
const ends: (() => void)[] = []

/** Fake timers at `NOW`, a quiet `console.warn`, and each test's runtimes and readers ended. */
export function receiveClock() {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => {
    for (const end of ends.splice(0)) end()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
}

/**
 * The Task with its services ready, as a wallet's, or never ready, as a demo page's. `show` reads the
 * visit as Receive does.
 */
export function receiveWork(
  ready: Array<ReadyAddress | null>,
  { requester, built = true }: { requester?: string; built?: boolean } = {},
) {
  const h = harness(ready, requester)
  const contracts = later<object>("contracts")
  const token = later<object>("token")
  const visits = createReceiveVisits()
  const work = receiveCodeWork({
    visits,
    needs: { contracts: contracts.service, token: token.service },
    deps: () => h.deps,
    now: () => Date.now(),
  })
  const runtime = startRuntime([work.task], {
    db: openDatabase(memoryBackend()),
    milestones: { after: async () => true, reached: () => false },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  ends.push(runtime.stop)
  if (built) {
    contracts.ready({})
    token.ready({})
  }
  return {
    ...h,
    visits,
    work,
    wake: (task: typeof work.task) => runtime.wake(task),
    show: () => void ends.push(visits.visit.subscribe(() => {})),
    code: () => visits.visit.get().code,
    end: (stop: () => void) => void ends.push(stop),
  }
}
