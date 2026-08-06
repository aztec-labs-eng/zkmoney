/**
 * The X sign-in popup relay. COOP severs `window.opener` for a popup that visits x.com, so the
 * callback hands the code back through same-origin storage instead; these pin the contract both
 * sides depend on. The COOP-crossing behaviour itself is browser-level and not reachable from jsdom.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ALIVE_TIMEOUT_MS,
  clearRelay,
  createBeaconWatcher,
  msSinceAlive,
  publishResult,
  readResult,
  RESULT_GRACE_MS,
  startAliveBeacon,
  X_RELAY_KEYS,
} from "@/features/onboarding/xAuthRelay"

describe("xAuthRelay", () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.useRealTimers())

  it("round-trips a result through storage", () => {
    publishResult({ code: "abc", state: "xyz" })
    expect(readResult()).toEqual({ code: "abc", state: "xyz" })
  })

  it("reports no result before the callback publishes", () => {
    expect(readResult()).toBeUndefined()
  })

  it("treats a half-written value as absent rather than rejecting the flow", () => {
    localStorage.setItem(X_RELAY_KEYS.result, "{not json")
    expect(readResult()).toBeUndefined()
  })

  it("clears both keys so an abandoned attempt cannot resolve the next one", () => {
    publishResult({ code: "stale", state: "old" })
    startAliveBeacon()()
    clearRelay()
    expect(readResult()).toBeUndefined()
    expect(msSinceAlive()).toBeUndefined()
  })

  it("beacon reports liveness, and goes stale past the timeout once stopped", () => {
    vi.useFakeTimers()
    const stop = startAliveBeacon()
    expect(msSinceAlive()).toBeLessThan(ALIVE_TIMEOUT_MS)

    // While it beats, staleness never accrues.
    vi.advanceTimersByTime(ALIVE_TIMEOUT_MS * 2)
    expect(msSinceAlive()).toBeLessThan(ALIVE_TIMEOUT_MS)

    // A closed callback window stops beating — that is the cancel signal.
    stop()
    vi.advanceTimersByTime(ALIVE_TIMEOUT_MS + 1)
    expect(msSinceAlive()).toBeGreaterThan(ALIVE_TIMEOUT_MS)
  })
})

/**
 * The opener's read of the beacon. Silence has to stay ambiguous — a callback blocked before it
 * could run looks exactly like a user still on x.com — so what matters is that the watcher never
 * calls it either way, and still reports which case ran out the clock.
 */
describe("createBeaconWatcher", () => {
  beforeEach(() => localStorage.clear())

  it("waits through silence rather than guessing at it", () => {
    const watcher = createBeaconWatcher()
    expect(watcher.tick()).toBe("wait")
    expect(watcher.everSeen()).toBe(false)
  })

  it("holds while the callback beats", () => {
    startAliveBeacon()
    const watcher = createBeaconWatcher()
    expect(watcher.tick()).toBe("wait")
    expect(watcher.everSeen()).toBe(true)
  })

  it("calls a beacon that started and then stopped a cancellation", () => {
    vi.useFakeTimers()
    const stop = startAliveBeacon()
    const watcher = createBeaconWatcher()
    expect(watcher.tick()).toBe("wait")

    stop()
    vi.advanceTimersByTime(ALIVE_TIMEOUT_MS + 1)
    expect(watcher.tick()).toBe("cancelled")
  })

  it("gives up on a callback that beats without ever publishing", () => {
    let clock = 0
    const watcher = createBeaconWatcher(() => clock)
    startAliveBeacon()

    expect(watcher.tick()).toBe("wait")
    clock += RESULT_GRACE_MS + 1
    // The beacon is still fresh; it is the missing result that ends the wait.
    expect(watcher.tick()).toBe("no-code")
  })

  it("remembers the callback reported in even after it goes away", () => {
    vi.useFakeTimers()
    const stop = startAliveBeacon()
    const watcher = createBeaconWatcher()
    watcher.tick()

    stop()
    clearRelay()
    vi.advanceTimersByTime(ALIVE_TIMEOUT_MS + 1)
    expect(watcher.tick()).toBe("wait")
    expect(watcher.everSeen()).toBe(true)
  })
})
