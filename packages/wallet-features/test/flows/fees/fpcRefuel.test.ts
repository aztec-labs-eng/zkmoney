// @vitest-environment node
/** The refuel task's checks run as background proofs, and a burst of owed checks shares one. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import {
  createClock,
  createFpcRefuelCursors,
  createProver,
  fixed,
  type FpcRefuelCursor,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type Runtime,
} from "@obsidion/front-core"
import type { FpcRefuelTarget } from "@obsidion/sdk"
import { fpcRefuels, REFUEL_COOLDOWN_MS } from "../../../src/flows/fees/fpcRefuel"

const settle = () => vi.advanceTimersByTimeAsync(0)

/** The tests start half a second past a whole second, so the page's clock ends the cooldown on the next one. */
const COOLDOWN_ENDS = REFUEL_COOLDOWN_MS + 500

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

const fpc = (address: string) => ({ address, artifact: {} } as unknown as FpcRefuelTarget)

let runtime: Runtime | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_500)
})
afterEach(() => {
  runtime?.stop()
  vi.useRealTimers()
})

/**
 * A started session's refuel task, owed nothing yet, over a fake check that ends when `checked`
 * resolves; `failing` fails once. Each check moves its FPC's cursor one block on.
 */
async function refuels(failing = new Set<string>()) {
  const prover = createProver({ now: () => Date.now() })
  const owed = memoryStore<ReadonlyMap<string, FpcRefuelTarget>>(new Map())
  const db = openDatabase(memoryBackend())
  const cursors = createFpcRefuelCursors({ db })
  const checked = deferred()
  const log: string[] = []
  const refuel = {
    async refuel(target: FpcRefuelTarget, cursor?: FpcRefuelCursor) {
      const address = target.address.toString()
      log.push(address)
      await checked.promise
      if (failing.delete(address)) throw new Error("rpc down")
      return { portal: "0xaa", block: (cursor?.block ?? 0n) + 1n }
    },
  }
  const task = fpcRefuels({
    owed,
    refuel: fixed("fpcRefuel", refuel),
    cursors,
    prover,
    now: () => Date.now(),
    seconds: createClock(1000, () => Date.now()),
  })
  const started = startRuntime([task], {
    db,
    milestones: { after: async () => true, reached: () => false },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  runtime = started
  /** What a sponsored flow's `oweFpcRefuel` does. */
  const owe = (target = fpc("0xa")) =>
    owed.set(new Map(owed.get()).set(target.address.toString(), target))
  await settle()
  return { prover, log, owe, checked, started, cursors }
}

describe("the FPC refuel task", () => {
  it("starts no check while a user flow runs", async () => {
    const { prover, log, owe } = await refuels()
    const flow = deferred()
    const running = prover.runUserFlow(() => flow.promise)
    owe()
    await settle()
    expect(log).toEqual([])
    flow.resolve()
    await running
    await settle()
    expect(log).toEqual(["0xa"])
  })

  it("makes a user flow started during a check wait it out", async () => {
    const { prover, log, owe, checked } = await refuels()
    owe()
    await settle()
    expect(log).toEqual(["0xa"])
    const running = prover.runUserFlow(async () => void log.push("flow"))
    await settle()
    expect(log).toEqual(["0xa"])
    checked.resolve()
    await running
    expect(log).toEqual(["0xa", "flow"])
  })

  it("runs a user flow started during the first of two checks before the second", async () => {
    const { prover, log, owe, checked } = await refuels()
    owe(fpc("0xa"))
    owe(fpc("0xb"))
    await settle()
    expect(log).toEqual(["0xa"])
    const running = prover.runUserFlow(async () => {
      log.push("flow")
      owe(fpc("0xa"))
    })
    checked.resolve()
    await running
    await settle()
    expect(log).toEqual(["0xa", "flow", "0xb"])
    // The flow owes 0xa again: its next check waits for the cooldown.
    await vi.advanceTimersByTimeAsync(COOLDOWN_ENDS)
    expect(log).toEqual(["0xa", "flow", "0xb", "0xa"])
  })

  it("gives two sponsored flows that end in a burst one check", async () => {
    const { prover, log, owe, checked } = await refuels()
    checked.resolve()
    const second = deferred()
    const first = prover.runUserFlow(async () => owe())
    const other = prover.runUserFlow(async () => {
      await second.promise
      owe()
    })
    await first
    await settle()
    second.resolve()
    await other
    await vi.advanceTimersByTimeAsync(2 * REFUEL_COOLDOWN_MS)
    expect(log).toEqual(["0xa"])
  })

  it("runs a check owed after the last one only once the cooldown has passed", async () => {
    const { log, owe, checked } = await refuels()
    checked.resolve()
    owe()
    await settle()
    owe()
    await vi.advanceTimersByTimeAsync(REFUEL_COOLDOWN_MS)
    expect(log).toEqual(["0xa"])
    await vi.advanceTimersByTimeAsync(COOLDOWN_ENDS - REFUEL_COOLDOWN_MS - 1)
    expect(log).toEqual(["0xa"])
    await vi.advanceTimersByTimeAsync(1)
    expect(log).toEqual(["0xa", "0xa"])
  })

  it("lets go of the page's clock when the session stops during the cooldown", async () => {
    const { log, owe, checked, started } = await refuels()
    checked.resolve()
    owe()
    await settle()
    owe()
    await settle()
    started.stop()
    await settle()
    expect(vi.getTimerCount()).toBe(0)
    expect(log).toEqual(["0xa"])
  })

  it("keeps a failed check's FPC, and the ones after it, owed for the check the next owe runs", async () => {
    const { log, owe, checked } = await refuels(new Set(["0xa"]))
    checked.resolve()
    owe(fpc("0xa"))
    owe(fpc("0xb"))
    await settle()
    expect(log).toEqual(["0xa"])
    await vi.advanceTimersByTimeAsync(COOLDOWN_ENDS)
    expect(log).toEqual(["0xa"])
    owe(fpc("0xc"))
    await settle()
    expect(log).toEqual(["0xa", "0xa", "0xb", "0xc"])
  })

  it("starts each check of an FPC at the cursor its last check saved", async () => {
    const { log, owe, checked, cursors } = await refuels(new Set(["0xa"]))
    checked.resolve()
    owe()
    await settle()
    expect(await cursors.get("0xa")).toBeUndefined()
    owe()
    await vi.advanceTimersByTimeAsync(COOLDOWN_ENDS)
    owe()
    await vi.advanceTimersByTimeAsync(COOLDOWN_ENDS)
    expect(log).toEqual(["0xa", "0xa", "0xa"])
    expect(await cursors.get("0xa")).toEqual({ portal: "0xaa", block: 2n })
  })

  it("proves nothing for a session stopped while its check waited for a user flow", async () => {
    const { prover, log, owe, started } = await refuels()
    const flow = deferred()
    const running = prover.runUserFlow(() => flow.promise)
    owe()
    await settle()
    started.stop()
    flow.resolve()
    await running
    await settle()
    expect(log).toEqual([])
  })
})
