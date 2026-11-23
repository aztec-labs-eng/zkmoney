// @vitest-environment node
/** The claim countdown's clock, which ticks only while a wait is set. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createClock } from "@obsidion/front-core"
import { countdownClock } from "../../../src/features/paylink/claimWindow"

describe("countdownClock", () => {
  beforeEach(() => vi.useFakeTimers({ now: 10_000 }))
  afterEach(() => vi.useRealTimers())

  it("ticks the page clock each second while a wait is set, and stops it once unread", () => {
    const seconds = createClock(1000, () => Date.now())
    const seen: number[] = []
    const clock = countdownClock(30, seconds)
    const off = clock.subscribe(() => seen.push(clock.get()))
    vi.advanceTimersByTime(2000)
    expect(seen).toEqual([11_000, 12_000])
    off()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("never starts the page clock without a wait", () => {
    const seconds = createClock(1000, () => Date.now())
    const ticks = vi.fn()
    countdownClock(undefined, seconds).subscribe(ticks)
    countdownClock(0, seconds).subscribe(ticks)
    vi.advanceTimersByTime(3000)
    expect(ticks).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
