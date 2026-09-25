/**
 * Only a refusal on the account's registered allowance gets the allowance copy. The voucher and
 * registration-broadcast rails refuse with the same assertion, but their one-use allowance is not the
 * account's and never renews, so those failures keep their flow's own report.
 */
import { describe, expect, it } from "vitest"
import { sponsorshipErrorCopy } from "../src/features/allowance/sponsorshipError"

const exhausted = new Error("Simulation failed", {
  cause: new Error("Assertion failed: allowance exhausted"),
})

describe("sponsorshipErrorCopy", () => {
  it.each(["contact:send", "paylink:create", "withdraw:submit"])(
    "explains a refused %s batch, wherever the reason sits",
    (context) => {
      const copy = sponsorshipErrorCopy(exhausted, context)
      expect(copy?.title).toBe("No sponsored transactions left")
      expect(copy?.message).toMatch(/was not sent/)
      expect(copy?.message).not.toMatch(/pay|fee/i)
    },
  )

  it("leaves a voucher or registration refusal to its flow's own report", () => {
    expect(sponsorshipErrorCopy(exhausted, "paylink:claim")).toBeUndefined()
    expect(sponsorshipErrorCopy(exhausted, "onboarding:register")).toBeUndefined()
    expect(sponsorshipErrorCopy(exhausted, "deposit:resolve")).toBeUndefined()
  })

  it("leaves every other failure to the generic report", () => {
    expect(
      sponsorshipErrorCopy(new Error("No active subscription for this rail"), "contact:send"),
    ).toBeUndefined()
    expect(sponsorshipErrorCopy("network down", "withdraw:submit")).toBeUndefined()
  })
})
