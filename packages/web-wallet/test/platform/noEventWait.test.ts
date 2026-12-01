// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { noEventWait } from "../../src/platform/noEventWait"

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("noEventWait", () => {
  it("is true once `ms` has passed, and leaves no timer behind", async () => {
    let passed: boolean | undefined
    void noEventWait(100, new AbortController().signal).then((p) => (passed = p))
    await vi.advanceTimersByTimeAsync(99)
    expect(passed).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(passed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("is false once the signal aborts, and leaves no timer behind", async () => {
    const stop = new AbortController()
    const wait = noEventWait(100, stop.signal)
    stop.abort()
    expect(await wait).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("is false at once for a signal that already aborted", async () => {
    expect(await noEventWait(100, AbortSignal.abort())).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
