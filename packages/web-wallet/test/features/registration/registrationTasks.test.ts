// A session's registration Tasks as the web Session composes them: when detection runs, and the
// broadcast a confirmed tag wakes. front-core's own tests cover each Task alone.
import { afterEach, describe, expect, it, vi } from "vitest"
import type { MockInstance } from "vitest"
import { loadRecords, memoryBackend, openDatabase, task } from "@obsidion/front-core"
import { sessionTasks } from "../../../src/app/sessionTasks"
import { openSession, type SessionDeps } from "../../../src/session/session"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { testPage } from "../../support/page"
import { pendingRecord, registrationTerms } from "../../support/registrationFixtures"
import { PAID } from "../../support/registrationPrices"
import { fakeClock, flush } from "../../../../front-core/test/engine/taskTable"
fakeClock()
const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

describe("a session's detection", () => {
  it("runs at once when a record opens or its address shows its first funds, and not again", async () => {
    let runs = 0
    const probe = task("registrationDetection", {
      needs: {},
      every: "once",
      run: async () => void runs++,
    })
    const features = (core: Parameters<SessionDeps["features"]>[0]) => {
      const real = sessionTasks(core)
      return { ...real, tasks: [probe], named: { ...real.named, registrationDetection: probe } }
    }
    const deps = pageSessionDeps(testPage())({ id: "a", prefix: "a." })
    const session = openSession(
      Object.assign(deps, { database: openDatabase(memoryBackend()), features }),
    )
    ends.push(session.close)
    await session.registrations.ready
    await flush()
    expect(runs).toBe(1)
    const { phase, broadcast, retries, startTime, ...record } = pendingRecord()
    void [phase, broadcast, retries, startTime]
    await session.registrations.start({ type: "started", record })
    await flush()
    expect(runs).toBe(2)
    await session.registrations.apply(record.sipaAddress, { type: "funded" })
    await flush()
    expect(runs).toBe(2)
    // Its address's first funds, as a SIPA pass saves them, and not a later rise.
    const fields = { sipaAddress: record.sipaAddress, networkId: "0xnet", amount: "0" }
    await session.sipaDeposits.adopt({
      ...fields,
      phase: "resolved",
      startTime: 0,
      intent: "registration",
    } as never)
    const held = (heldBalance: string) =>
      session.db.write((w) =>
        session.sipaDeposits.applyAll(
          [[record.sipaAddress, { type: "observed", fields: { heldBalance } }]],
          w,
        ),
      )
    await held("5")
    await flush()
    expect(runs).toBe(3)
    await held("6")
    await flush()
    expect(runs).toBe(3)
  })
})

describe("a session's tag confirmation", () => {
  it("confirms a settled paid tag and wakes the broadcasts its address now owes", async () => {
    type Core = Parameters<SessionDeps["features"]>[0]
    let wake: MockInstance<Core["wake"]> | undefined
    let broadcasts: unknown
    const features = (core: Core) => {
      wake = vi.spyOn(core, "wake")
      const real = sessionTasks(core)
      broadcasts = real.named.sipaBroadcasts
      return { ...real, tasks: real.tasks.filter((t) => t.name === "registrationEntry") }
    }
    const deps = pageSessionDeps(testPage())({ id: "a", prefix: "a." })
    const session = openSession(
      Object.assign(deps, { database: openDatabase(memoryBackend()), features }),
    )
    ends.push(session.close)
    await session.registrations.ready
    const fee = String(PAID.fee)
    const { phase, broadcast, retries, startTime, ...record } = pendingRecord()
    void [phase, broadcast, retries, startTime]
    const terms = registrationTerms({ fee, minDeposit: String(PAID.min) })
    await session.registrations.start({
      type: "started",
      record: { ...record, fee },
      terms,
      route: "paid",
    })
    expect(wake).not.toHaveBeenCalledWith(broadcasts)
    await vi.advanceTimersByTimeAsync(20_000)
    const [stored] = await loadRecords(session.registrations.view)
    expect(stored?.tagConfirmed).toBe(true)
    expect(wake).toHaveBeenCalledWith(broadcasts)
  })
})
