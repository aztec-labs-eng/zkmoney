// The Savings settle pass is a session task: it runs at the start and on a wake, and every 30 s,
// shown or hidden, only while a move waits on it. `passed` says whether the last pass ended clean.
import { afterEach, describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { memoryBackend, openDatabase, startRuntime, type SavingsSource } from "@obsidion/front-core"
import { savingsSettle } from "../../../src/features/savings/savingsTasks"
import {
  fakeClock,
  flush,
  later,
  sessions,
  table,
} from "../../../../front-core/test/engine/taskTable"

const TICK = 30_000
const ends: (() => void)[] = []
fakeClock()
afterEach(() => ends.splice(0).forEach((end) => end()))

function harness() {
  const h = sessions(startRuntime)
  ends.push(h.end)
  const savings = later<SavingsSource | null>("savings")
  const settle = vi.fn(async () => {})
  let due = false
  const built = savingsSettle(savings.resource, () => due)
  h.tasks.push(built.task)
  const ready = () => savings.ready({ settle } as never)
  return { h, savings, settle, built, ready, due: (next: boolean) => void (due = next) }
}

describe("savingsSettle", () => {
  it("passes at the start, then every 30 s while a move waits, hidden too", async () => {
    const s = harness()
    await table(
      [
        ["start, Savings pending", s.h.start, TICK, 0],
        ["Savings is ready", s.ready, 0, 1],
        ["nothing waits", () => {}, 3 * TICK, 1],
        ["a move waits", () => s.due(true), TICK, 2],
        ["hidden", s.h.hide, 2 * TICK, 4],
        ["shown, the move settled", () => (s.h.show(), s.due(false)), 2 * TICK, 5],
        ["stop", s.h.stop, 2 * TICK, 5],
        ["restart", s.h.start, 0, 6],
      ],
      () => s.settle.mock.calls.length,
    )
  })

  it("passes on a wake with nothing due, and records whether the pass ended clean", async () => {
    const s = harness()
    s.ready()
    const runtime = startRuntime(s.h.tasks, {
      db: openDatabase(memoryBackend()),
      milestones: { after: async () => true, reached: () => false },
      visible: s.h.visible.readonly,
      pace: createPace(),
    })
    ends.push(() => runtime.stop())
    await flush()
    expect(s.built.passed.get()).toBe(true)
    s.settle.mockRejectedValueOnce(new Error("moves unreadable"))
    await runtime.wake(s.built.task)
    expect(s.settle).toHaveBeenCalledTimes(2)
    expect(s.built.passed.get()).toBe(false)
  })

  it("starts no pass while a pass a replaced source left running goes on", async () => {
    const s = harness()
    let finish!: () => void
    const first = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    s.savings.ready({ settle: first } as never)
    s.h.start()
    await flush()
    expect(first).toHaveBeenCalledTimes(1)
    s.ready()
    await flush()
    expect(s.settle).not.toHaveBeenCalled()
    finish()
    await flush()
    expect(s.settle).toHaveBeenCalledTimes(1)
  })

  it("never passes where the profile has no Savings", async () => {
    const s = harness()
    s.due(true)
    s.savings.ready(null)
    s.h.start()
    await vi.advanceTimersByTimeAsync(3 * TICK)
    expect(s.settle).not.toHaveBeenCalled()
    expect(s.built.passed.get()).toBeUndefined()
  })
})
