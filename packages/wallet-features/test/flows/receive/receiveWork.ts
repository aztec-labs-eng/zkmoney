/** Receive's code Task over memory codes, run by a runtime on the test's fake clock. */
import { afterEach, beforeEach, vi } from "vitest"
import { createReceiveVisits, startRuntime } from "@obsidion/front-core/headless"
import { later, sessions } from "../../../../front-core/test/engine/taskTable"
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
 * The Task in a session's runtime, with its services ready, as a wallet's, or never ready, as a demo
 * page's. `show` reads the visit as Receive does, and returns how Receive leaves.
 */
export function receiveWork(
  ready: Array<ReadyAddress | null>,
  {
    requester,
    built = true,
    started = true,
  }: { requester?: string; built?: boolean; started?: boolean } = {},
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
  let runtime: ReturnType<typeof startRuntime> | undefined
  const runs = sessions((tasks, deps) => (runtime = startRuntime(tasks, deps)))
  runs.tasks.push(work.task)
  ends.push(runs.end)
  const build = () => {
    contracts.ready({})
    token.ready({})
  }
  if (started) runs.start()
  if (built) build()
  return {
    ...h,
    visits,
    work,
    runs,
    build,
    /** The token's Service rebuilds: it is pending until `build`. */
    rebuild: () => token.lose(),
    wake: (task: typeof work.task) => runtime!.wake(task),
    show: () => {
      const leave = visits.visit.subscribe(() => {})
      ends.push(leave)
      return leave
    },
    code: () => visits.visit.get().code,
    end: (stop: () => void) => void ends.push(stop),
  }
}
