import { describe, expect, it } from "vitest"
import {
  DEFAULT_LAPTOP_HINTS,
  checkRoute,
  hintsFor,
  requestedAttachment,
  slotForAttachment,
} from "../src/policy/slotRule.js"

describe("the slot rule", () => {
  it("binds a local answer to second and a cross-device answer to first", () => {
    expect(slotForAttachment("platform")).toBe("second")
    expect(slotForAttachment("cross-platform")).toBe("first")
  })

  it("asks a phone for its own passkey and a laptop for a phone's", () => {
    expect(requestedAttachment("phone")).toBe("platform")
    expect(requestedAttachment("laptop")).toBe("cross-platform")
  })
})

describe("the route rule", () => {
  it("a laptop needs a cross-platform answer on every ceremony", () => {
    expect(() => checkRoute("laptop", "cross-platform", true)).not.toThrow()
    expect(() => checkRoute("laptop", "cross-platform", false)).not.toThrow()
    for (const creating of [true, false]) {
      expect(() => checkRoute("laptop", "platform", creating)).toThrow(
        expect.objectContaining({ name: "PhoneRequiredError" }),
      )
      expect(() => checkRoute("laptop", undefined, creating)).toThrow(
        expect.objectContaining({ name: "PhoneRequiredError" }),
      )
    }
  })

  it("a phone needs a platform answer at creation and accepts any at assertion", () => {
    expect(() => checkRoute("phone", "platform", true)).not.toThrow()
    expect(() => checkRoute("phone", "cross-platform", true)).toThrow(
      expect.objectContaining({ name: "LocalPasskeyRequiredError" }),
    )
    expect(() => checkRoute("phone", undefined, true)).toThrow(
      expect.objectContaining({ name: "LocalPasskeyRequiredError" }),
    )
    expect(() => checkRoute("phone", "cross-platform", false)).not.toThrow()
    expect(() => checkRoute("phone", undefined, false)).not.toThrow()
  })
})

describe("hints", () => {
  it("steer a laptop to a phone by default, send none for null, and never steer a phone", () => {
    expect(hintsFor("laptop")).toBe(DEFAULT_LAPTOP_HINTS)
    expect(hintsFor("laptop", undefined)).toEqual(["hybrid"])
    expect(hintsFor("laptop", null)).toBeUndefined()
    expect(hintsFor("laptop", ["security-key"])).toEqual(["security-key"])
    expect(hintsFor("phone")).toBeUndefined()
    expect(hintsFor("phone", ["hybrid"])).toBeUndefined()
  })
})
