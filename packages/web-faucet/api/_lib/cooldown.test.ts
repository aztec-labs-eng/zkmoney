import { beforeEach, describe, expect, it } from "vitest"
import { checkCooldown, CooldownError, resetCooldowns, stampCooldown } from "./cooldown.js"

describe("cooldown", () => {
  beforeEach(resetCooldowns)

  it("allows the first request and blocks within the window", () => {
    const t0 = 1_000_000
    expect(() => checkCooldown(["k"], 60, t0)).not.toThrow()
    stampCooldown(["k"], t0)
    expect(() => checkCooldown(["k"], 60, t0 + 30_000)).toThrow(CooldownError)
  })

  it("allows again after the window and reports retry seconds", () => {
    const t0 = 1_000_000
    stampCooldown(["k"], t0)
    try {
      checkCooldown(["k"], 60, t0 + 10_000)
      expect.unreachable()
    } catch (err) {
      expect((err as CooldownError).retryAfterSeconds).toBe(50)
    }
    expect(() => checkCooldown(["k"], 60, t0 + 61_000)).not.toThrow()
  })

  it("blocks if any key is hot", () => {
    const t0 = 1_000_000
    stampCooldown(["a"], t0)
    expect(() => checkCooldown(["b", "a"], 60, t0 + 1_000)).toThrow(CooldownError)
  })

  it("is a no-op with a zero window", () => {
    stampCooldown(["k"], 1_000_000)
    expect(() => checkCooldown(["k"], 0, 1_000_001)).not.toThrow()
  })
})
