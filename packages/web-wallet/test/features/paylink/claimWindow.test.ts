// @vitest-environment node
/** The claim countdown reads `m:ss` under an hour and `h:mm:ss` from an hour on. */
import { describe, expect, it } from "vitest"
import { formatClaimCountdown } from "../../../src/features/paylink/claimWindow"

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
