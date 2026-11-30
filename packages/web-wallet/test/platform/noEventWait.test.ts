// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { noEventWait } from "../../src/platform/noEventWait"

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("noEventWait", () => {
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
