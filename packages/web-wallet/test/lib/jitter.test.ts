import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { l1Spread } from "../../src/config/env"
import { spreadOver } from "../../src/lib/jitter"

/** The Desktop build, with the launcher's Tor setting on. */
function torOn() {
  vi.stubEnv("VITE_DESKTOP_BUILD", "true")
  vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/l1-submit", capabilities: ["tor"] })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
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
  it("starts groups at least 200 ms apart however short the window", async () => {
    const { startedAt, run } = recorder()
    const pass = spreadOver(100, Date.now, () => 0.5)(["a", "b", "c"], run)
    await vi.advanceTimersByTimeAsync(1_000)
    await pass
    expect([...startedAt.values()].sort((x, y) => x - y)).toEqual([0, 200, 400])
  })

  it("stops waiting when the pass is aborted", async () => {
    const controller = new AbortController()
    const { startedAt, run } = recorder()
    const pass = spreadOver(10_000, Date.now, () => 0.5)(["a", "b"], run, controller.signal)
    const settled = expect(pass).rejects.toThrow()
    controller.abort(new Error("stop"))
    await settled
    await vi.advanceTimersByTimeAsync(10_000)
    expect(startedAt.size).toBe(0)
  })
})

describe("l1Spread", () => {
  it("in a browser build, starts every group at once", async () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "")
    const { startedAt, run } = recorder()
    await l1Spread(10_000)(["a", "b", "c"], run)
    expect([...startedAt.values()]).toEqual([0, 0, 0])
  })

  it("with Tor on in the Desktop build, spreads the groups", async () => {
    torOn()
    const { startedAt, run } = recorder()
    const pass = l1Spread(100)(["a", "b"], run)
    await vi.advanceTimersByTimeAsync(1_000)
    await pass
    expect(new Set(startedAt.values()).size).toBe(2)
  })
})
