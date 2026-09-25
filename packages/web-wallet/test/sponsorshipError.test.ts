import { describe, expect, it } from "vitest"
import { sponsorshipErrorCopy } from "../src/features/allowance/sponsorshipError"

describe("sponsorshipErrorCopy", () => {
  it("explains a batch the ClaimFPC refused for want of a use, wherever the reason sits", () => {
    const direct = new Error("Assertion failed: allowance exhausted")
    const wrapped = new Error("Simulation failed", { cause: direct })
    expect(sponsorshipErrorCopy(direct)?.title).toBe("No sponsored transactions left")
    expect(sponsorshipErrorCopy(wrapped)?.message).toMatch(/was not sent/)
    expect(sponsorshipErrorCopy(wrapped)?.message).not.toMatch(/pay|fee/i)
  })

  it("leaves every other failure to the generic report", () => {
    expect(sponsorshipErrorCopy(new Error("No active subscription for this rail"))).toBeUndefined()
    expect(sponsorshipErrorCopy("network down")).toBeUndefined()
  })
})
