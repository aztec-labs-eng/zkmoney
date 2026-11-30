/**
 * Only a refusal on the account's registered allowance gets the allowance code. The voucher and
 * registration-broadcast rails refuse with the same assertion, but their one-use allowance is not the
 * account's and never renews, so those failures keep their flow's own report.
 */
import { describe, expect, it } from "vitest"
import { sponsorshipErrorCode, sponsorshipErrorWords } from "../../src/allowance/sponsorshipError"
import { errorCatalog } from "../../src/errorCatalog"

const exhausted = new Error("Simulation failed", {
  cause: new Error("Assertion failed: allowance exhausted"),
})
const drained = new Error(
  "Invalid tx: Insufficient fee payer balance (required=7484993534692000000, available=7303099756045634134)",
)
const overCap = new Error(
  "Assertion failed: Gas settings exceed whitelist max_fee 'assert(max_possible_fee <= max_fee, " +
    '"Gas settings exceed whitelist max_fee")\'',
)

describe("sponsorshipErrorCode", () => {
  it.each([
    "contact:send",
    "paylink:create",
    "withdraw:submit",
    "deposit:resolve",
    "request-link:create",
  ])("codes a refused %s batch, wherever the reason sits", (context) => {
    expect(sponsorshipErrorCode(exhausted, context)).toBe("sponsorship.allowanceExhausted")
  })

  it("leaves a voucher or registration refusal to its flow's own report", () => {
    expect(sponsorshipErrorCode(exhausted, "paylink:claim")).toBeUndefined()
    expect(sponsorshipErrorCode(exhausted, "onboarding:register")).toBeUndefined()
  })

  it.each(["contact:send", "paylink:claim", "onboarding:register"])(
    "codes a %s batch the drained FPC could not pay for",
    (context) => {
      expect(sponsorshipErrorCode(drained, context)).toBe("sponsorship.paused")
    },
  )

  it.each(["contact:send", "withdraw:submit", "paylink:claim"])(
    "codes a %s batch priced above the FPC's fee cap",
    (context) => {
      expect(sponsorshipErrorCode(overCap, context)).toBe("sponsorship.feesTooHigh")
    },
  )

  it("leaves every other failure to the generic report", () => {
    expect(
      sponsorshipErrorCode(new Error("No active subscription for this rail"), "contact:send"),
    ).toBeUndefined()
    expect(sponsorshipErrorCode("network down", "withdraw:submit")).toBeUndefined()
  })
})

describe("sponsorshipErrorWords", () => {
  it("gives the refusal code's words", () => {
    expect(sponsorshipErrorWords(overCap, "withdraw:submit")).toBe(
      errorCatalog["sponsorship.feesTooHigh"].words,
    )
  })

  it("gives nothing for a failure that is not a refusal", () => {
    expect(sponsorshipErrorWords(new Error("network down"), "withdraw:submit")).toBeUndefined()
  })
})
