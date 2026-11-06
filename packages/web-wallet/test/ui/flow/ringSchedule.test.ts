// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRingSchedule } from "../../../src/ui/flow/RingStage/ringSchedule"
import type { RingPhase } from "../../../src/ui/flow/RingStage/RingLoader"

const motion = { reducedMotion: false }

/** The block the stage shows for its latest change. */
const shownBlock = (schedule: ReturnType<typeof createRingSchedule>, change: number) => {
  const state = schedule.state.get()
  return state.change === change ? state.block : null
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("ring schedule", () => {
  it("fades a plain change's block in at 400ms", () => {
    const schedule = createRingSchedule("bridging", "pending")
    const change = schedule.change("bridging", "slow", motion)
    expect(shownBlock(schedule, change)).toBeNull()
    vi.advanceTimersByTime(399)
    expect(shownBlock(schedule, change)).toBeNull()
    vi.advanceTimersByTime(1)
    expect(shownBlock(schedule, change)).toBe("slow")
  })

  it("lags the ring 150ms, then holds it on bridging until the flip lands", () => {
    const schedule = createRingSchedule("bridging", "pending")
    schedule.change("arriving", "filled", motion)
    vi.advanceTimersByTime(149)
    expect(schedule.state.get().next).toBeUndefined()
    vi.advanceTimersByTime(1)
    expect(schedule.state.get()).toMatchObject({ ring: "bridging", next: "arriving" })
    schedule.settled("arriving")
    expect(schedule.state.get()).toMatchObject({ ring: "arriving", next: undefined })
  })

  it("shows the arrived block 900ms after the ring settles on arrived", () => {
    const schedule = createRingSchedule("arriving", "filled")
    const change = schedule.change("arrived", "landed", motion)
    vi.advanceTimersByTime(2000)
    expect(schedule.state.get().next).toBe("arrived")
    expect(shownBlock(schedule, change)).toBeNull()
    schedule.settled("arrived")
    vi.advanceTimersByTime(899)
    expect(shownBlock(schedule, change)).toBeNull()
    vi.advanceTimersByTime(1)
    expect(shownBlock(schedule, change)).toBe("landed")
  })

  it("never shows the arrived block before 400ms", () => {
    const schedule = createRingSchedule("arrived", "landed")
    vi.advanceTimersByTime(1000)
    const change = schedule.change("arrived", "landed-again", motion)
    vi.advanceTimersByTime(399)
    expect(shownBlock(schedule, change)).toBeNull()
    vi.advanceTimersByTime(1)
    expect(shownBlock(schedule, change)).toBe("landed-again")
  })

  it("skips a block whose change is overtaken before it shows", () => {
    const schedule = createRingSchedule("bridging", "pending")
    const first = schedule.change("bridging", "slow", motion)
    vi.advanceTimersByTime(300)
    const second = schedule.change("bridging", "stuck", motion)
    expect(second).not.toBe(first)
    vi.advanceTimersByTime(399)
    expect(shownBlock(schedule, second)).toBeNull()
    vi.advanceTimersByTime(1)
    expect(shownBlock(schedule, second)).toBe("stuck")
  })

  it("ignores a landing for a phase the ring no longer heads to", () => {
    const schedule = createRingSchedule("bridging", "pending")
    schedule.change("arriving", "filled", motion)
    vi.advanceTimersByTime(150)
    schedule.settled("arrived" satisfies RingPhase)
    expect(schedule.state.get().ring).toBe("bridging")
  })

  it("repeats of the same inputs keep the change", () => {
    const schedule = createRingSchedule("bridging", "pending")
    const change = schedule.change("arriving", "filled", motion)
    expect(schedule.change("arriving", "filled", motion)).toBe(change)
  })

  it("switches ring and block at once under reduced motion", async () => {
    const schedule = createRingSchedule("bridging", "pending")
    const change = schedule.change("arrived", "landed", { reducedMotion: true })
    await Promise.resolve()
    expect(schedule.state.get()).toMatchObject({ ring: "arrived", next: undefined })
    expect(shownBlock(schedule, change)).toBe("landed")
    expect(vi.getTimerCount()).toBe(0)
  })

  it("stop clears the pending switches and start arms them again", () => {
    const schedule = createRingSchedule("bridging", "pending")
    const stop = schedule.start()
    const change = schedule.change("arriving", "filled", motion)
    stop()
    vi.advanceTimersByTime(5000)
    expect(schedule.state.get()).toMatchObject({ ring: "bridging", block: "pending", change: 0 })
    schedule.start()
    vi.advanceTimersByTime(400)
    expect(schedule.state.get()).toMatchObject({ next: "arriving" })
    expect(shownBlock(schedule, change)).toBe("filled")
  })
})
