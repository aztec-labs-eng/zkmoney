import { describe, expect, it } from "vitest"
import { hashSeed, rng } from "./seeded"

describe("seeded rng", () => {
  it("is deterministic per label", () => {
    const a = rng("dust")
    const b = rng("dust")
    for (let i = 0; i < 50; i++) expect(a()).toBe(b())
  })

  it("differs across labels", () => {
    expect(rng("a")()).not.toBe(rng("b")())
    expect(hashSeed("a")).not.toBe(hashSeed("b"))
  })

  it("stays in [0, 1)", () => {
    const r = rng("range")
    for (let i = 0; i < 1000; i++) {
      const v = r()
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
    }
  })
})
