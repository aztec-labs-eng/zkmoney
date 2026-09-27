import { describe, expect, it } from "vitest"
import {
  canCancelAt,
  claimWaitSeconds,
  formatClaimCountdown,
} from "../src/features/paylink/claimWindow"

describe("claimWaitSeconds", () => {
  it("is unknown until both timestamps are known", () => {
    expect(claimWaitSeconds(undefined, 100)).toBeUndefined()
    expect(claimWaitSeconds(100, undefined)).toBeUndefined()
    expect(claimWaitSeconds(undefined, undefined)).toBeUndefined()
  })

  it("counts down to from_claimable plus the proving margin, then is 0", () => {
    expect(claimWaitSeconds(100, 99)).toBe(31)
    expect(claimWaitSeconds(100, 129)).toBe(1)
    expect(claimWaitSeconds(100, 130)).toBe(0)
    expect(claimWaitSeconds(100, 131)).toBe(0)
  })
})

describe("canCancelAt", () => {
  it("closes the cancel offer a proving margin before from_claimable", () => {
    expect(canCancelAt(1000, 969)).toBe(true)
    expect(canCancelAt(1000, 970)).toBe(false)
    expect(canCancelAt(1000, 1000)).toBe(false)
  })
})

describe("formatClaimCountdown", () => {
  it("renders m:ss under an hour", () => {
    expect(formatClaimCountdown(0)).toBe("0:00")
    expect(formatClaimCountdown(5)).toBe("0:05")
    expect(formatClaimCountdown(100)).toBe("1:40")
  })

  it("renders h:mm:ss once an hour has elapsed", () => {
    expect(formatClaimCountdown(3661)).toBe("1:01:01")
  })

  it("clamps negative remaining to zero", () => {
    expect(formatClaimCountdown(-12)).toBe("0:00")
  })
})
