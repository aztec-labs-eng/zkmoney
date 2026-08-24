import { describe, expect, it } from "vitest"
import { provingPercent } from "../../src/features/contacts/PayWorking"

describe("provingPercent", () => {
  it("starts at the floor, climbs fast then slows, never hits the cap", () => {
    expect(provingPercent(0)).toBe(10)
    const at15 = provingPercent(15_000)
    const at30 = provingPercent(30_000)
    expect(at15).toBeGreaterThan(50)
    expect(at30 - at15).toBeLessThan(at15 - 10)
    expect(provingPercent(10 * 60_000)).toBeLessThanOrEqual(95)
  })
})
