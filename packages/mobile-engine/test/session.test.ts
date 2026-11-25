// The deposit replay on front-core's Runtime, over a balance read the test writes as the scan does.
import { createPace } from "@obsidion/core/cadence"
import {
  createCatchUp,
  createMilestones,
  derived,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type BalanceEntry,
} from "@obsidion/front-core/headless"
import { afterEach, describe, expect, it, vi } from "vitest"
import { depositReplay, shownBalance, type DepositPass } from "../src/app/depositReplay"
import type { EngineBalance } from "../src/protocol"

const DAI = { symbol: "DAI", decimals: 18 }

let stop = () => {}
afterEach(() => {
  stop()
  vi.useRealTimers()
})

/** The replay running, with each balance the app would be shown. */
function replaying(replay: Parameters<typeof depositReplay>[0]["replay"], scan: () => void) {
  const read = memoryStore<BalanceEntry | undefined>(undefined)
  const deposits = depositReplay({
    now: Date.now,
    replay,
    refreshBalance: async () => scan(),
    replayed: () => {},
  })
  const shown: (EngineBalance | undefined)[] = []
  const figure = derived([read, deposits.completeSince], (entry, since) =>
    shownBalance(entry, since, DAI),
  )
  const off = figure.subscribe(() => void shown.push(figure.get()))
  const milestones = createMilestones({ catchUp: createCatchUp(), sinceLoad: () => 0 })
  const runtime = startRuntime([deposits.task], {
    db: openDatabase(memoryBackend()),
    milestones,
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: Date.now,
    sinceLoad: () => 0,
  })
  stop = () => (off(), runtime.stop(), milestones.stop())
  const write = (atomic: bigint) =>
    read.set({ scope: "s", token: "t", atomic, readAt: Date.now(), updatedAt: Date.now() })
  return { shown, write, latest: () => shown.at(-1) }
}

describe("deposit replay", () => {
  it("calls the balance complete while the last pass stored every deposit", async () => {
    vi.useFakeTimers()
    let endFirst!: (pass: DepositPass) => void
    const passes: Promise<DepositPass>[] = [
      new Promise((resolve) => (endFirst = resolve)),
      Promise.resolve("settling"),
      Promise.resolve("stored"),
      Promise.resolve("short"),
    ]
    const page = replaying(
      () => passes.shift() ?? Promise.resolve("stored"),
      () => {},
    )
    await vi.advanceTimersByTimeAsync(1)
    page.write(5n)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.latest()).toEqual({ ...DAI, atomic: "5", complete: false })
    // A pass that fell short is tried again, and one that waits on L2 looks again within a minute.
    endFirst("short")
    await vi.advanceTimersByTimeAsync(20_000)
    expect(page.latest()?.complete).toBe(false)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(page.latest()?.complete).toBe(true)
    // The pass a minute later falls short, so a deposit may be missing again.
    await vi.advanceTimersByTimeAsync(50_000)
    expect(page.latest()?.complete).toBe(false)
  })

  it.each([
    { name: "on the first pass", storingPass: 1, readFails: false },
    // The balance stays unread through the pass after it, which finds nothing new to store.
    { name: "on a later pass, with the balance unread", storingPass: 2, readFails: true },
  ])(
    "calls no balance complete over a figure older than a deposit stored $name",
    async ({ storingPass, readFails }) => {
      vi.useFakeTimers()
      let passes = 0
      let stored = false
      let failing = false
      let shownAtStore = Infinity
      // As the scan does: a read it cannot make writes nothing.
      const scan = () => !failing && page.write(stored ? 100n : 0n)
      const page = replaying(async (_signal, reread) => {
        passes++
        if (passes > storingPass + 1) failing = false
        if (passes !== storingPass) return "stored"
        stored = true
        failing = readFails
        shownAtStore = page.shown.length
        await reread()
        return "stored"
      }, scan)
      page.write(0n)
      // The scan's own passes, every 5 s.
      const timer = setInterval(scan, 5_000)
      await vi.advanceTimersByTimeAsync(240_000)
      clearInterval(timer)
      expect(page.latest()).toEqual({ ...DAI, atomic: "100", complete: true })
      const complete = page.shown
        .slice(shownAtStore)
        .flatMap((figure) => (figure?.complete ? [figure.atomic] : []))
      expect(new Set(complete)).toEqual(new Set(["100"]))
    },
  )
})
