// @vitest-environment node
/** A ClaimFPC refusal is read off its text anywhere in the cause chain; nothing else reads as one. */
import { describe, expect, it } from "vitest"
import { sponsorshipRefusal } from "../../src/core/sponsorship/refusal"

const wrapped = (text: string) => new Error("Simulation failed", { cause: new Error(text) })

describe("sponsorshipRefusal", () => {
  it.each([
    [
      "Invalid tx: Insufficient fee payer balance (required=7484993534692000000, available=1)",
      "sponsorship.paused",
    ],
    ["Assertion failed: Gas settings exceed whitelist max_fee", "sponsorship.feesTooHigh"],
    ["Assertion failed: allowance exhausted", "sponsorship.allowanceExhausted"],
  ])("reads %s as %s, wherever it sits", (text, code) => {
    expect(sponsorshipRefusal(new Error(text), true)).toBe(code)
    expect(sponsorshipRefusal(wrapped(text), true)).toBe(code)
  })

  it("leaves an exhausted allowance that is not the account's own to its flow", () => {
    expect(sponsorshipRefusal(wrapped("Assertion failed: allowance exhausted"), false)).toBeUndefined()
  })

  it("reads any other failure as none", () => {
    expect(sponsorshipRefusal(wrapped("No active subscription for this rail"), true)).toBeUndefined()
  })
})
