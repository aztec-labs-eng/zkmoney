// @vitest-environment node
// A task's bounded backoff: its tries, its give-up, and its count across a reload.
import { createPace } from "@obsidion/core/cadence"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createCatchUp } from "../../../src/engine/store/catchUp"
import { openDatabase } from "../../../src/engine/store/database"
import { createMilestones } from "../../../src/engine/runtime/milestones"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import {
  startRuntime,
  task,
  type Runtime,
  type RuntimeDeps,
  type Task,
} from "../../../src/engine/runtime/runtime"
import { memoryStore } from "../../../src/engine/store/store"
import { flush } from "../taskTable"

describe("a bounded backoff", () => {
  let runtime: Runtime | undefined
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    runtime?.stop()
    vi.useRealTimers()
  })
  const start = (tasks: Task[], deps: Partial<RuntimeDeps> = {}) =>
    (runtime = startRuntime(tasks, {
      db: openDatabase(memoryBackend()),
      milestones: createMilestones({
        catchUp: createCatchUp(),
        sinceLoad: () => performance.now(),
      }),
      visible: memoryStore(true).readonly,
      pace: createPace(),
      now: () => Date.now(),
      sinceLoad: () => performance.now(),
      ...deps,
    }))
  const failing = () => {
    let n = 0
    return vi.fn(async () => {
      throw new Error(`down ${++n}`)
    })
  }
  const bounded = (run: () => Promise<void>, giveUp: (error: unknown) => void) =>
    task("t", {
      needs: {},
      every: "once",
      backoff: { baseMs: 1_000, maxMs: 4_000, tries: 3, giveUp },
      run,
    })

  it("tries `tries` times on its schedule, then gives up once with the last failure", async () => {
    const backend = memoryBackend()
    const run = failing()
    const giveUp = vi.fn()
    start([bounded(run, giveUp)], { db: openDatabase(backend) })
    await flush()
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(run).toHaveBeenCalledTimes(2)
    expect(giveUp).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(3)
    expect(giveUp).toHaveBeenCalledOnce()
    expect(giveUp).toHaveBeenCalledWith(new Error("down 3"))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run).toHaveBeenCalledTimes(3)
    expect(giveUp).toHaveBeenCalledOnce()
    expect([...backend.entries.keys()]).toEqual([])
  })

  it("counts the tries an earlier page load saved toward the bound", async () => {
    const db = openDatabase(memoryBackend())
    const run = failing()
    const first = vi.fn()
    const rt = start([bounded(run, first)], { db })
    await flush()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).toHaveBeenCalledTimes(2)
    rt.stop()
    const giveUp = vi.fn()
    start([bounded(run, giveUp)], { db })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(run).toHaveBeenCalledTimes(3)
    expect(giveUp).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run).toHaveBeenCalledTimes(3)
    expect(first).not.toHaveBeenCalled()
  })

  it("starts a fresh count for a run after it gave up", async () => {
    const run = failing()
    const giveUp = vi.fn()
    const task = bounded(run, giveUp)
    const rt = start([task])
    await flush()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(run).toHaveBeenCalledTimes(3)
    expect(giveUp).toHaveBeenCalledOnce()
    await rt.wake(task)
    expect(run).toHaveBeenCalledTimes(4)
    expect(giveUp).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(run).toHaveBeenCalledTimes(6)
    expect(giveUp).toHaveBeenCalledTimes(2)
    expect(giveUp).toHaveBeenLastCalledWith(new Error("down 6"))
  })
})
