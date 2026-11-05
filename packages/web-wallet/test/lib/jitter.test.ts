// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { spreadOver } from "../../src/lib/jitter"

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

/** When each item started, ms after the pass began. */
function recorder() {
  const startedAt = new Map<string, number>()
  const begin = Date.now()
  const run = async (item: string) => {
    startedAt.set(item, Date.now() - begin)
  }
  return { startedAt, run }
}

describe("spreadOver", () => {
  it("in the Desktop build, starts each group in its own slot of the window, in shuffled order", async () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "true")
    // Two shuffle draws (swap c with a, then keep b), then one draw within each slot.
    const draws = [0, 0.9, 0.5, 0.1, 0.9]
    const spread = spreadOver(9_000, () => draws.shift()!)
    const { startedAt, run } = recorder()

    const pass = spread(["a", "b", "c"], run)
    await vi.advanceTimersByTimeAsync(9_000)
    await pass

    expect(Object.fromEntries(startedAt)).toEqual({ c: 1_400, b: 3_280, a: 8_520 })
  })

  it("starts groups at least 200 ms apart however short the window", async () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "true")
    const { startedAt, run } = recorder()
    const pass = spreadOver(100, () => 0.5)(["a", "b", "c"], run)
    await vi.advanceTimersByTimeAsync(1_000)
    await pass
    expect([...startedAt.values()].sort((x, y) => x - y)).toEqual([0, 200, 400])
  })

  it("stops waiting when the pass is aborted", async () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "true")
    const controller = new AbortController()
    const { startedAt, run } = recorder()
    const pass = spreadOver(10_000, () => 0.5)(["a", "b"], run, controller.signal)
    const settled = expect(pass).rejects.toThrow()
    controller.abort(new Error("stop"))
    await settled
    await vi.advanceTimersByTimeAsync(10_000)
    expect(startedAt.size).toBe(0)
  })

  it("in a browser build, starts every group at once", async () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "")
    const { startedAt, run } = recorder()
    await spreadOver(10_000, () => 0.9)(["a", "b", "c"], run)
    expect([...startedAt.values()]).toEqual([0, 0, 0])
  })
})
