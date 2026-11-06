import { describe, expect, it } from "vitest"
import { MIN_START_GAP_MS, startSlots } from "../../src/utils/startSlots.js"

const draws =
  (...values: number[]) =>
  () =>
    values.shift()!

describe("startSlots", () => {
  it("places each start in a random free slot of the window", () => {
    // 45 slots: the middle one, then the first and last of those left.
    const next = startSlots({ windowMs: 9_000, now: () => 0, random: draws(0.5, 0, 0.99) })
    expect([next(), next(), next()]).toEqual([4_400, 0, 8_800])
  })

  it("starts callers past a full window one gap apart", () => {
    const next = startSlots({ windowMs: 100, now: () => 0, random: () => 0.5 })
    expect([next(), next(), next()]).toEqual([0, MIN_START_GAP_MS, 2 * MIN_START_GAP_MS])
  })
})
