import { describe, expect, it } from "vitest"
import { daysUntil } from "./countdown"

describe("daysUntil", () => {
  const now = new Date("2026-07-28T00:00:00Z")

  it("counts whole days ahead", () => {
    expect(daysUntil(new Date("2026-08-11T00:00:00Z"), now)).toBe(14)
  })

  it("rounds a partial day up", () => {
    expect(daysUntil(new Date("2026-07-29T06:00:00Z"), now)).toBe(2)
  })

  it("returns 0 for a target in the past or exactly now", () => {
    expect(daysUntil(new Date("2026-07-27T00:00:00Z"), now)).toBe(0)
    expect(daysUntil(now, now)).toBe(0)
  })

  it("returns 0 for an unparseable target", () => {
    expect(daysUntil(new Date("nope"), now)).toBe(0)
  })
})
