import { describe, expect, it } from "vitest"
import { linkSummary, sendSummary } from "../../../src/core/services/payments/paymentSummary"

describe("sendSummary", () => {
  it("leads with the amount in dollars as typed and ends with the tag", () => {
    expect(sendSummary("12.50", "bob")).toMatch(/^\$12\.50\b.*\B@bob$/)
    expect(sendSummary("3", "alice")).toMatch(/^\$3\b.*\B@alice$/)
  })
})

describe("linkSummary", () => {
  it("leads with the amount in dollars, or names no amount when it has none", () => {
    expect(linkSummary(25)).toMatch(/^\$25\b/)
    expect(linkSummary("3.50")).toMatch(/^\$3\.50\b/)
    expect(linkSummary(null)).not.toMatch(/\$|\d/)
    expect(linkSummary(undefined)).toBe(linkSummary(null))
  })
})
