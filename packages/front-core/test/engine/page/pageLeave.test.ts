// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { openPageTasks } from "../../../src/engine/page/pageLeave"
import type { Leaving } from "../../../src/engine/page/page"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { flush } from "../taskTable"

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function exit(stopPxe: () => Promise<void>, database = openDatabase(memoryBackend())) {
  const leaving = memoryStore<Leaving>("no")
  const leavePage = vi.fn(async () => {})
  const reported: (() => void)[] = []
  const page = openPageTasks({
    database,
    leaving,
    stopPxe,
    platform: {
      navigation: { leavePage } as never,
      errors: {
        logoutFailed: (_e: unknown, retry?: () => void) => void reported.push(retry!),
      } as never,
      startedAt: 0,
    },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
  })
  return { leaving, leavePage, reported, page }
}

it("waits for a committed sign-out, then stops the PXE before it leaves", async () => {
  const order: string[] = []
  const { leaving, leavePage, page } = exit(async () => void order.push("stop"))
  leavePage.mockImplementation(async () => void order.push("leave"))
  leaving.set("leaving")
  await flush()
  expect(order).toEqual([])
  leaving.set("stopping")
  await page.wake(page.tasks.leave)
  expect(order).toEqual(["stop", "leave"])
})

it("retries a failed stop 0.5, 1 and 2 s apart, then reports the last failure with a retry that leaves", async () => {
  const stopPxe = vi.fn(async () => {})
  for (let i = 0; i < 4; i++) stopPxe.mockRejectedValueOnce(new Error("busy"))
  const { leaving, leavePage, reported, page } = exit(stopPxe)
  leaving.set("stopping")
  await page.wake(page.tasks.leave)
  expect(stopPxe).toHaveBeenCalledTimes(1)
  for (const [ms, calls] of [
    [500, 2],
    [1_000, 3],
    [2_000, 4],
  ]) {
    await vi.advanceTimersByTimeAsync(ms - 1)
    expect(stopPxe).toHaveBeenCalledTimes(calls! - 1)
    await vi.advanceTimersByTimeAsync(1)
    expect(stopPxe).toHaveBeenCalledTimes(calls!)
  }
  expect(leaving.get()).toBe("stuck")
  expect(reported).toHaveLength(1)
  expect(leavePage).not.toHaveBeenCalled()

  reported[0]!()
  await flush()
  expect(leaving.get()).toBe("stopping")
  expect(stopPxe).toHaveBeenCalledTimes(5)
  expect(leavePage).toHaveBeenCalledOnce()
})

it("counts the tries an earlier page load made toward the four", async () => {
  const database = openDatabase(memoryBackend())
  const stopPxe = vi.fn(async () => {
    throw new Error("busy")
  })
  const before = exit(stopPxe, database)
  before.leaving.set("stopping")
  await before.page.wake(before.page.tasks.leave)
  await vi.advanceTimersByTimeAsync(500)
  expect(stopPxe).toHaveBeenCalledTimes(2)
  await flush()

  const { leaving, reported, page } = exit(stopPxe, database)
  leaving.set("stopping")
  await vi.advanceTimersByTimeAsync(1_000)
  await page.wake(page.tasks.leave)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(leaving.get()).toBe("stuck")
  expect(reported).toHaveLength(1)
})
