// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createCatchUp } from "../../src/engine/catchUp"
import { createMilestones, type After } from "../../src/engine/milestones"

/** The real catch-up flag, with an outside pass to toggle and a count of the holds the sync takes. */
function catchUpSource() {
  const real = createCatchUp()
  let outside: (() => void) | undefined
  let own = 0
  return {
    status: real.status,
    begin: () => {
      own++
      const end = real.begin()
      let ended = false
      return () => {
        if (ended) return
        ended = true
        own--
        end()
      }
    },
    set: (value: boolean) => {
      if (value && !outside) outside = real.begin()
      if (!value && outside) {
        outside()
        outside = undefined
      }
    },
    ownHolds: () => own,
  }
}

const FIRST: After = { firstBalance: true }
const RESTORE: After = { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } }
const SETTLED: After = { firstBalance: true, depositsReplayed: true, movesReplayed: true }
const AT_HEAD: After = { ...SETTLED, historyAtHead: true }

describe("milestones", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const create = (waits = {}, catchUp = catchUpSource()) => createMilestones({ catchUp, waits })
  const waiter = (m: ReturnType<typeof create>, after: After) => {
    const state = { over: false }
    void m.after(after).then((over) => (state.over = over))
    return state
  }

  it("settles the balance only once the first balance and the deposits are both in", async () => {
    const m = create()
    const settled = waiter(m, SETTLED)
    m.mark("depositsReplayed")
    await vi.advanceTimersByTimeAsync(0)
    expect(settled.over).toBe(false)
    m.mark("firstBalance")
    await vi.advanceTimersByTimeAsync(0)
    expect(settled.over).toBe(true)
  })

  it("releases a first-balance reader without the deposits", async () => {
    const m = create()
    const first = waiter(m, FIRST)
    const settled = waiter(m, SETTLED)
    m.mark("firstBalance")
    await vi.advanceTimersByTimeAsync(0)
    expect(first.over).toBe(true)
    expect(settled.over).toBe(false)
  })

  it("releases each reader at its milestones, and reports them reached", async () => {
    const m = create()
    const readers = { FIRST, RESTORE, SETTLED, AT_HEAD }
    const over = Object.fromEntries(Object.entries(readers).map(([k, a]) => [k, waiter(m, a)]))
    const released = () => Object.keys(over).filter((k) => over[k].over)

    m.mark("firstBalance")
    await vi.advanceTimersByTimeAsync(0)
    expect(released()).toEqual(["FIRST"])
    // No boot sync: nothing to replay.
    expect(m.reached("movesReplayed")).toBe(true)

    m.mark("depositsReplayed")
    await vi.advanceTimersByTimeAsync(0)
    // Restore readers wait for the balance like the rest.
    expect(released()).toEqual(["FIRST", "RESTORE", "SETTLED"])

    m.mark("historyAtHead")
    await vi.advanceTimersByTimeAsync(0)
    expect(released()).toEqual(Object.keys(readers))
    expect(m.reached("historyAtHead")).toBe(true)
  })

  it("does not report a milestone reached whose wait only gave up", async () => {
    const m = create()
    const first = waiter(m, { firstBalance: 1_000 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(first.over).toBe(true)
    expect(m.reached("firstBalance")).toBe(false)
  })

  it("bounds the deposits wait from the first balance", async () => {
    const m = create()
    const settled = waiter(m, { ...SETTLED, depositsReplayed: 1_000 })
    m.mark("firstBalance")
    await vi.advanceTimersByTimeAsync(999)
    expect(settled.over).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled.over).toBe(true)
  })

  it("releases history only after the balance, however early the scanner reached head", async () => {
    const m = create()
    const atHead = waiter(m, AT_HEAD)
    m.mark("historyAtHead")
    m.mark("firstBalance")
    await vi.advanceTimersByTimeAsync(0)
    expect(atHead.over).toBe(false)
    m.mark("depositsReplayed")
    await vi.advanceTimersByTimeAsync(0)
    expect(atHead.over).toBe(true)
  })

  it("bounds the history wait from the balance", async () => {
    const m = create()
    const atHead = waiter(m, { ...SETTLED, historyAtHead: 1_000 })
    m.mark("firstBalance")
    m.mark("depositsReplayed")
    await vi.advanceTimersByTimeAsync(999)
    expect(atHead.over).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(atHead.over).toBe(true)
  })

  it("opens the boot sync on a catch-up before settle, holding its own catch-up until settle", async () => {
    const catchUp = catchUpSource()
    const m = create({}, catchUp)
    expect(m.sync.get().syncing).toBe(false)
    catchUp.set(true)
    catchUp.set(false)
    expect(m.sync.get().syncing).toBe(true)
    expect(catchUp.status.get()).toBe(true) // bridges the gap before the next catch-up
    m.mark("firstBalance")
    m.mark("depositsReplayed")
    m.mark("movesReplayed")
    m.mark("oldVersionsRead")
    await vi.advanceTimersByTimeAsync(0)
    expect(m.sync.get().syncing).toBe(false)
    expect(catchUp.ownHolds()).toBe(0)
    catchUp.set(true)
    expect(m.sync.get().syncing).toBe(false)
    expect(catchUp.ownHolds()).toBe(0)
  })

  it("on a catching-up device, releases restore readers at the first balance and settles once the moves are replayed too", async () => {
    const catchUp = catchUpSource()
    const m = create({}, catchUp)
    m.mark("oldVersionsRead")
    catchUp.set(true)
    const restore = waiter(m, RESTORE)
    const settled = waiter(m, SETTLED)

    m.mark("firstBalance")
    await vi.advanceTimersByTimeAsync(0)
    expect(restore.over).toBe(true)
    expect(m.reached("movesReplayed")).toBe(false)

    m.mark("depositsReplayed")
    await vi.advanceTimersByTimeAsync(0)
    expect(settled.over).toBe(false)
    expect(m.sync.get().syncing).toBe(true)

    m.mark("movesReplayed")
    await vi.advanceTimersByTimeAsync(0)
    expect(settled.over).toBe(true)
    expect(m.sync.get().syncing).toBe(false)
  })

  it("keeps the boot sync open past the readers' bounds until the replays end", async () => {
    const catchUp = catchUpSource()
    const m = create({ deposits: 1_000 }, catchUp)
    catchUp.set(true)
    const settled = waiter(m, { ...SETTLED, depositsReplayed: 1_000, movesReplayed: 1_000 })
    m.mark("firstBalance")
    m.mark("oldVersionsRead")
    // Each bound starts when the wait before it ends.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(settled.over).toBe(true)
    expect(m.sync.get().syncing).toBe(true)
    expect(catchUp.ownHolds()).toBe(1)

    m.mark("depositsReplayed")
    m.mark("movesReplayed")
    await vi.advanceTimersByTimeAsync(0)
    expect(m.sync.get().syncing).toBe(false)
    expect(catchUp.ownHolds()).toBe(0)
  })

  it("closes a boot sync whose replays never end on its own backstop after the first balance", async () => {
    const catchUp = catchUpSource()
    const m = create({ deposits: 1_000, sync: 3_000 }, catchUp)
    catchUp.set(true)
    m.mark("firstBalance")
    await vi.advanceTimersByTimeAsync(2_999)
    expect(m.sync.get().syncing).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(m.sync.get().syncing).toBe(false)
    expect(catchUp.ownHolds()).toBe(0)
  })

  it("holds the boot sync open until the old versions are read, or its backstop", async () => {
    for (const read of [true, false]) {
      const catchUp = catchUpSource()
      const m = create({ sync: 3_000 }, catchUp)
      catchUp.set(true)
      const settled = waiter(m, SETTLED)
      m.mark("firstBalance")
      m.mark("depositsReplayed")
      m.mark("movesReplayed")
      await vi.advanceTimersByTimeAsync(2_999)
      expect(settled.over).toBe(true)
      expect(m.sync.get().syncing).toBe(true)
      if (read) m.mark("oldVersionsRead")
      await vi.advanceTimersByTimeAsync(read ? 0 : 1)
      expect(m.sync.get().syncing).toBe(false)
      expect(catchUp.ownHolds()).toBe(0)
    }
  })

  it("closes a boot sync whose first balance never comes after the bound, for good", async () => {
    const catchUp = catchUpSource()
    const m = create({ boot: 1_000 }, catchUp)
    catchUp.set(true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(m.sync.get().syncing).toBe(false)
    expect(catchUp.ownHolds()).toBe(0)
    catchUp.set(false)
    catchUp.set(true)
    expect(m.sync.get().syncing).toBe(false)
  })

  it("reports replay progress only while the boot sync is open", async () => {
    const catchUp = catchUpSource()
    const m = create({}, catchUp)
    m.mark("oldVersionsRead")
    m.progress("deposits", 1, 4)
    expect(m.sync.get().progress).toBeNull() // no sync open yet
    catchUp.set(true)
    expect(m.sync.get().progress).toBeNull() // total not known yet
    m.progress("deposits", 1, 4)
    expect(m.sync.get().progress).toBe(0.25)
    m.mark("firstBalance")
    m.mark("depositsReplayed")
    m.mark("movesReplayed")
    await vi.advanceTimersByTimeAsync(0)
    expect(m.sync.get().progress).toBeNull()
    m.progress("deposits", 3, 4)
    expect(m.sync.get().progress).toBeNull()
  })

  it("counts each old-version source in the progress, below 1 until all are read", () => {
    const catchUp = catchUpSource()
    const m = create({}, catchUp)
    const progress = () => m.sync.get().progress
    catchUp.set(true)
    m.progress("deposits", 1, 2)
    expect(progress()).toBe(1 / 3) // an unreported read counts as one unit
    m.mark("depositsReplayed")
    expect(progress()).toBe(2 / 3)
    m.progress("oldVersions", 1, 2)
    expect(progress()).toBe(3 / 4)
    m.mark("oldVersionsRead")
    expect(progress()).toBe(1)
  })

  it("keeps progress below 1 while the SIPA pass has not reported, and never lowers it", () => {
    const catchUp = catchUpSource()
    const m = create({}, catchUp)
    const progress = () => m.sync.get().progress
    catchUp.set(true)
    m.progress("oldVersions", 0, 2)
    m.mark("oldVersionsRead")
    expect(progress()).toBe(2 / 3) // an unreported pass counts as one unit
    m.progress("deposits", 1, 4)
    expect(progress()).toBe(2 / 3) // 3/6 would go down
    m.progress("deposits", 3, 4)
    expect(progress()).toBe(5 / 6)
  })

  it("never holds a warm start whose catch-up begins after settle", async () => {
    const catchUp = catchUpSource()
    const m = create({}, catchUp)
    m.mark("firstBalance")
    m.mark("depositsReplayed")
    await vi.advanceTimersByTimeAsync(0)
    catchUp.set(true)
    expect(m.sync.get().syncing).toBe(false)
  })

  it("bounds each wait from the end of the one before it", async () => {
    const m = create()
    const settled = waiter(m, { firstBalance: 1_000, depositsReplayed: 1_000 })
    await vi.advanceTimersByTimeAsync(900)
    m.mark("firstBalance")
    await vi.advanceTimersByTimeAsync(999)
    expect(settled.over).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled.over).toBe(true)
  })

  it("ends a wait false on its abort or on stop, and logs the settled balance once", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    const m = create()
    const aborted = new AbortController()
    const first = m.after(FIRST, aborted.signal)
    const settled = m.after(SETTLED)
    aborted.abort()
    expect(await first).toBe(false)
    m.mark("firstBalance")
    m.mark("depositsReplayed")
    expect(await settled).toBe(true)
    expect(
      log.mock.calls.filter(([line]) => String(line).includes("[boot] balance settled")),
    ).toHaveLength(1)
    const later = m.after(AT_HEAD)
    m.stop()
    expect(await later).toBe(false)
    log.mockRestore()
  })
})
