import { describe, expect, it } from "vitest"
import {
  checkRoute,
  offerableTransports,
  hintsFor,
  isSecurityKey,
  requestedAttachment,
  signInHintsFor,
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

describe("telling a security key from a phone", () => {
  it("takes another device answering over physical transports only", () => {
    for (const transports of [["usb"], ["nfc", "usb"], ["ble"], ["smart-card"]]) {
      expect(isSecurityKey({ authenticatorAttachment: "cross-platform", transports })).toBe(true)
    }
  })

  it("treats anything less certain as a phone, so the backup gate still applies", () => {
    const notKeys = [
      ["hybrid"],
      ["hybrid", "internal"],
      ["usb", "hybrid"],
      ["usb", "internal"],
      // A transport this code has never heard of says nothing about how the answer arrived.
      ["usb", "something-new"],
      ["something-new"],
      [],
    ]
    for (const transports of notKeys) {
      expect(isSecurityKey({ authenticatorAttachment: "cross-platform", transports })).toBe(false)
    }
    expect(
      isSecurityKey({ authenticatorAttachment: "cross-platform", transports: undefined }),
    ).toBe(false)
    expect(isSecurityKey({ authenticatorAttachment: "platform", transports: ["usb"] })).toBe(false)
    expect(isSecurityKey({ transports: ["usb"] })).toBe(false)
  })
})

describe("the transports a ceremony offers", () => {
  it("a laptop drops the device's own, which the route rule would refuse anyway", () => {
    expect(offerableTransports("laptop", ["hybrid", "internal"])).toEqual(["hybrid"])
    expect(offerableTransports("laptop", ["usb", "nfc"])).toEqual(["usb", "nfc"])
  })

  it("a phone keeps its own, the only answer it accepts", () => {
    expect(offerableTransports("phone", ["hybrid", "internal"])).toEqual(["hybrid", "internal"])
  })

  it("a laptop record naming nothing else falls back to the cross-device set", () => {
    const crossDevice = ["hybrid", "usb", "nfc", "ble", "smart-card"]
    expect(offerableTransports("laptop", ["internal"])).toEqual(crossDevice)
    expect(offerableTransports("laptop", [])).toEqual(crossDevice)
    expect(offerableTransports("laptop", undefined)).toEqual(crossDevice)
  })

  it("a laptop never offers the device's own, whatever the record holds", () => {
    for (const recorded of [["hybrid", "internal"], ["internal"], [], undefined]) {
      expect(offerableTransports("laptop", recorded)).not.toContain("internal")
    }
  })

  it("a phone with no recorded transports sends nothing", () => {
    expect(offerableTransports("phone", [])).toBeUndefined()
    expect(offerableTransports("phone", undefined)).toBeUndefined()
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
  it("are absent by default so a laptop sees both routes, sent only when asked for, never on a phone", () => {
    expect(hintsFor("laptop")).toBeUndefined()
    expect(hintsFor("laptop", undefined)).toBeUndefined()
    expect(hintsFor("laptop", null)).toBeUndefined()
    expect(hintsFor("laptop", ["security-key"])).toEqual(["security-key"])
    expect(hintsFor("phone")).toBeUndefined()
    expect(hintsFor("phone", ["hybrid"])).toBeUndefined()
  })

  it("a laptop sign-in names both routes it accepts, since a local answer is refused anyway", () => {
    expect(signInHintsFor("laptop")).toEqual(["hybrid", "security-key"])
    expect(signInHintsFor("laptop", undefined)).toEqual(["hybrid", "security-key"])
    // Both, never hybrid alone: a sheet that honours hybrid may drop the security-key row.
    expect(signInHintsFor("laptop")).toContain("security-key")
  })

  it("a laptop sign-in still takes a consumer's own hints, and its suppression", () => {
    expect(signInHintsFor("laptop", ["security-key"])).toEqual(["security-key"])
    expect(signInHintsFor("laptop", null)).toBeUndefined()
  })

  it("a phone sign-in sends none: another phone over QR is an answer it accepts", () => {
    expect(signInHintsFor("phone")).toBeUndefined()
    expect(signInHintsFor("phone", ["hybrid"])).toBeUndefined()
    expect(signInHintsFor("phone", null)).toBeUndefined()
  })
})
