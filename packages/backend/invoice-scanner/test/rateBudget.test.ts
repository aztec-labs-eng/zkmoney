import { describe, expect, it } from "vitest"
import { QUOTA_UNITS, RateBudget } from "../src/gmail/rateBudget.js"

/** A clock the sleeps drive, so the tests assert on waits without serving them. */
function fakeClock() {
  let at = 1_000_000
  const waits: number[] = []
  return {
    now: () => at,
    sleep: async (ms: number) => {
      waits.push(ms)
      at += ms
    },
    waits,
    advance: (ms: number) => {
      at += ms
    },
  }
}

describe("RateBudget", () => {
  it("spends from the burst without waiting", async () => {
    const clock = fakeClock()
    const budget = new RateBudget({
      unitsPerSecond: 100,
      burstUnits: 100,
      now: clock.now,
      sleep: clock.sleep,
    })

    for (let i = 0; i < 20; i++) await budget.spend(QUOTA_UNITS.messagesGet)

    expect(clock.waits).toEqual([])
    expect(budget.throttledMs).toBe(0)
  })

  it("waits for the refill once the burst is gone", async () => {
    const clock = fakeClock()
    const budget = new RateBudget({
      unitsPerSecond: 100,
      burstUnits: 10,
      now: clock.now,
      sleep: clock.sleep,
    })

    await budget.spend(10)
    await budget.spend(10)

    // 10 units at 100/sec.
    expect(clock.waits).toEqual([100])
    expect(budget.throttledMs).toBe(100)
  })

  it("counts units, not calls, so a body fetch costs more than a history page", async () => {
    const clock = fakeClock()
    const budget = new RateBudget({
      unitsPerSecond: 100,
      burstUnits: 0,
      now: clock.now,
      sleep: clock.sleep,
    })

    await budget.spend(QUOTA_UNITS.historyList)
    await budget.spend(QUOTA_UNITS.messagesGet)

    expect(clock.waits).toEqual([20, 50])
  })

  it("serialises concurrent spenders instead of letting both read the same tokens", async () => {
    const clock = fakeClock()
    const budget = new RateBudget({
      unitsPerSecond: 100,
      burstUnits: 10,
      now: clock.now,
      sleep: clock.sleep,
    })

    await Promise.all([budget.spend(10), budget.spend(10), budget.spend(10)])

    expect(clock.waits).toEqual([100, 100])
  })

  it("a penalty stalls the whole tenant, not just the call that tripped it", async () => {
    const clock = fakeClock()
    const budget = new RateBudget({
      unitsPerSecond: 100,
      burstUnits: 100,
      now: clock.now,
      sleep: clock.sleep,
    })

    budget.penalise(5_000)
    await budget.spend(1)

    expect(clock.waits).toEqual([5_000])
  })

  it("serves the penalty once, not per call", async () => {
    const clock = fakeClock()
    const budget = new RateBudget({
      unitsPerSecond: 100,
      burstUnits: 100,
      now: clock.now,
      sleep: clock.sleep,
    })

    budget.penalise(1_000)
    await budget.spend(1)
    await budget.spend(1)

    expect(clock.waits).toEqual([1_000])
  })
})
