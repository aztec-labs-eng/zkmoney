/** The claim countdown's format, its label and the clock it ticks on. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createClock,
  memoryStore,
  type ArrivalGrid,
  type QueryState,
} from "@obsidion/front-core/headless"
import { fmt } from "../../src/fmt"
import {
  countdownClock,
  formatClaimCountdown,
  selectClaimCountdown,
} from "../../src/paylink/claimWindow"
import copy from "../../src/paylink/claimWindow.copy"

describe("formatClaimCountdown", () => {
  it("pads seconds under an hour and drops the fraction", () => {
    expect(formatClaimCountdown(65.9)).toBe("1:05")
    expect(formatClaimCountdown(3599)).toBe("59:59")
  })

  it("shows hours once an hour is left", () => {
    expect(formatClaimCountdown(3600)).toBe("1:00:00")
    expect(formatClaimCountdown(3 * 3600 + 7 * 60 + 9)).toBe("3:07:09")
  })

  it("reads a negative remainder as zero", () => {
    expect(formatClaimCountdown(-5)).toBe("0:00")
  })
})

describe("countdownClock", () => {
  beforeEach(() => vi.useFakeTimers({ now: 10_000 }))
  afterEach(() => vi.useRealTimers())
  const still = memoryStore(0).readonly

  it("ticks the page clock each second while a wait is set, and stops it once unread", () => {
    const seconds = createClock(1000, () => Date.now())
    const seen: number[] = []
    const clock = countdownClock(30, seconds, still)
    const off = clock.subscribe(() => seen.push(clock.get()))
    vi.advanceTimersByTime(2000)
    expect(seen).toEqual([11_000, 12_000])
    off()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("never starts the page clock without a wait", () => {
    const seconds = createClock(1000, () => Date.now())
    const ticks = vi.fn()
    countdownClock(undefined, seconds, still).subscribe(ticks)
    countdownClock(0, seconds, still).subscribe(ticks)
    vi.advanceTimersByTime(3000)
    expect(ticks).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("selectClaimCountdown", () => {
  /** Twelve-second slots from zero. */
  const GRID: QueryState<ArrivalGrid> = {
    status: "ready",
    value: { l1GenesisTime: 0, slotDuration: 12 } as ArrivalGrid,
    refreshing: false,
  }
  const NO_GRID: QueryState<ArrivalGrid> = { status: "pending", refreshing: false }

  it("shows nothing without a wait or a chain time", () => {
    expect(selectClaimCountdown(undefined, 1200, 1200, GRID, undefined)).toBeUndefined()
    expect(selectClaimCountdown(0, 1200, 1200, GRID, undefined)).toBeUndefined()
    expect(selectClaimCountdown(30, undefined, 1200, GRID, undefined)).toBeUndefined()
  })

  it("counts to the opening block on the grid, about it until the lead is measured", () => {
    expect(selectClaimCountdown(30, 1200, 1200, GRID, undefined)).toBe(
      fmt(copy.readyInAbout, { countdown: formatClaimCountdown(36) }),
    )
    expect(selectClaimCountdown(30, 1200, 1200, GRID, 2)).toBe(
      fmt(copy.readyIn, { countdown: formatClaimCountdown(34) }),
    )
  })

  it("steps with each block off the grid, or with no grid read", () => {
    const wait = fmt(copy.readyIn, { countdown: formatClaimCountdown(30) })
    expect(selectClaimCountdown(30, 1200, 5000, GRID, undefined)).toBe(wait)
    expect(selectClaimCountdown(30, 1200, 1200, NO_GRID, undefined)).toBe(wait)
  })

  it("is ready any moment once the opening block is due", () => {
    expect(selectClaimCountdown(1, 1200, 1212, GRID, undefined)).toBe(copy.readyAnyMoment)
  })
})
