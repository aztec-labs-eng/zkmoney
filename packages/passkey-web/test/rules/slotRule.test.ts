import { APPLE_ICLOUD_AAGUID, YUBIKEY_5_NFC_AAGUID, ZERO_AAGUID } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import { providerNameFor } from "../../src/rules/passkeyProviders.js"
import {
  EVERY_SIGN_IN_ROUTE,
  checkAssertionRoute,
  checkCreationRoute,
  chosenKeyHints,
  creationHintsFor,
  creationTimeoutMs,
  offerableTransports,
  impliedKeyTransports,
  isPhysicalOnly,
  isSecurityKey,
  requestedAttachment,
  residentKeyFor,
  signInHintsFor,
  signInKeyChoices,
  slotForAttachment,
} from "../../src/rules/slotRule.js"

describe("the slot rule", () => {
  it("binds a local answer to second and a cross-device answer to first", () => {
    expect(slotForAttachment("platform")).toBe("second")
    expect(slotForAttachment("cross-platform")).toBe("first")
  })

  it("asks a laptop for a phone's, and asks a phone for nothing so its sheet can offer a key", () => {
    expect(requestedAttachment("laptop")).toBe("cross-platform")
    expect(requestedAttachment("phone")).toBeUndefined()
  })

  it("gives a laptop creation five minutes, and names no timeout for a phone", () => {
    expect(creationTimeoutMs("laptop")).toBe(300_000)
    expect(creationTimeoutMs("phone")).toBeUndefined()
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
      ["usb", "hybrid"],
      ["usb", "internal"],
      ["usb", "something-new"],
      [],
    ]
    for (const transports of notKeys) {
      expect(isSecurityKey({ authenticatorAttachment: "cross-platform", transports })).toBe(false)
    }
    expect(
      isSecurityKey({ authenticatorAttachment: "cross-platform", transports: undefined }),
    ).toBe(false)
    expect(isSecurityKey({ authenticatorAttachment: "platform", transports: ["usb"] })).toBe(false)
  })

  it("takes another device listing no transports when the attested id is all zeros", () => {
    expect(
      isSecurityKey({
        authenticatorAttachment: "cross-platform",
        transports: [],
        attestedAaguid: ZERO_AAGUID,
      }),
    ).toBe(true)
  })

  it("keeps an empty list a phone when any id was reported, or none was attested", () => {
    for (const attestedAaguid of [YUBIKEY_5_NFC_AAGUID, undefined]) {
      expect(
        isSecurityKey({
          authenticatorAttachment: "cross-platform",
          transports: [],
          attestedAaguid,
        }),
      ).toBe(false)
    }
  })

  it("lets a zero id override neither the list nor the attachment", () => {
    for (const transports of [["hybrid"], undefined]) {
      expect(
        isSecurityKey({
          authenticatorAttachment: "cross-platform",
          transports,
          attestedAaguid: ZERO_AAGUID,
        }),
      ).toBe(false)
    }
    expect(
      isSecurityKey({
        authenticatorAttachment: "platform",
        transports: [],
        attestedAaguid: ZERO_AAGUID,
      }),
    ).toBe(false)
  })

  it("a recorded list is physical only when every entry is a physical transport", () => {
    expect(isPhysicalOnly(["usb"])).toBe(true)
    expect(isPhysicalOnly(["usb", "nfc"])).toBe(true)
    expect(isPhysicalOnly([])).toBe(false)
  })
})

describe("what an assertion implies about its authenticator", () => {
  it("another device that cannot be backed up is a key, asked over every physical route but ble", () => {
    expect(
      impliedKeyTransports({ authenticatorAttachment: "cross-platform", backupEligible: false }),
    ).toEqual(["usb", "nfc", "smart-card"])
  })

  it("implies nothing for a synced passkey, a local answer, or an unreadable flag", () => {
    expect(
      impliedKeyTransports({ authenticatorAttachment: "cross-platform", backupEligible: true }),
    ).toBeUndefined()
    expect(
      impliedKeyTransports({ authenticatorAttachment: "platform", backupEligible: false }),
    ).toBeUndefined()
    expect(impliedKeyTransports({ authenticatorAttachment: "cross-platform" })).toBeUndefined()
    expect(impliedKeyTransports({ backupEligible: false })).toBeUndefined()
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
    expect(offerableTransports("laptop", undefined)).toEqual(crossDevice)
  })

  it("a phone with no recorded transports sends nothing", () => {
    expect(offerableTransports("phone", [])).toBeUndefined()
  })

  it("with the local route allowed, a laptop sends no restriction — even a hybrid-only record can't hide the local copy", () => {
    expect(offerableTransports("laptop", ["hybrid"], true)).toBeUndefined()
    expect(offerableTransports("laptop", [], true)).toBeUndefined()
  })

  it("with the local route allowed, a hardware key's physical-only list still opens the prompt on the key", () => {
    expect(offerableTransports("laptop", ["usb"], true)).toEqual(["usb"])
    expect(offerableTransports("laptop", ["usb", "hybrid"], true)).toBeUndefined()
  })
})

describe("the creation route rule", () => {
  it("a laptop needs another device, whatever class answered", () => {
    for (const securityKey of [true, false]) {
      expect(() => checkCreationRoute("laptop", "cross-platform", securityKey)).not.toThrow()
    }
    expect(() => checkCreationRoute("laptop", "platform", false)).toThrow(
      expect.objectContaining({ code: "passkey.phoneRequired" }),
    )
    expect(() => checkCreationRoute("laptop", "platform", true)).toThrow(
      expect.objectContaining({ code: "passkey.securityKeyRequired" }),
    )
  })

  it("a phone takes its own passkey, or a security key, and refuses another phone", () => {
    expect(() => checkCreationRoute("phone", "platform", false)).not.toThrow()
    expect(() => checkCreationRoute("phone", "cross-platform", true)).not.toThrow()
    expect(() => checkCreationRoute("phone", "cross-platform", false)).toThrow(
      expect.objectContaining({ code: "passkey.localPasskeyRequired" }),
    )
  })

  it("holds a chained answer to the class the creation admitted", () => {
    expect(() => checkCreationRoute("phone", "platform", true)).toThrow(
      expect.objectContaining({ code: "passkey.securityKeyRequired" }),
    )
  })

  it("refuses an unreported attachment on either posture, even for a key", () => {
    for (const posture of ["phone", "laptop"] as const) {
      for (const securityKey of [true, false]) {
        expect(() => checkCreationRoute(posture, undefined, securityKey)).toThrow(
          expect.objectContaining({ code: expect.stringMatching(/Required$/) }),
        )
      }
    }
  })

  it("names what answered a laptop only when the browser reported this device", () => {
    const answered = "Bitwarden"
    expect(() => checkCreationRoute("laptop", "platform", false, answered)).toThrow(
      expect.objectContaining({
        code: "passkey.phoneRequired",
        data: { variant: "named", provider: answered },
      }),
    )
    expect(() => checkCreationRoute("laptop", undefined, false, answered)).toThrow(
      expect.objectContaining({ code: "passkey.phoneRequired", data: { variant: "create" } }),
    )
  })

  it("ends a laptop's refusal with the advice it is given, and only then", () => {
    const advice = { advice: "bitwarden", host: "wallet.test.zk.money" } as const
    const named = { variant: "named", provider: "Bitwarden" }
    expect(() =>
      checkCreationRoute("laptop", "platform", false, "Bitwarden", undefined, advice),
    ).toThrow(expect.objectContaining({ data: { ...named, ...advice } }))
    expect(() => checkCreationRoute("laptop", "platform", false, "Bitwarden")).toThrow(
      expect.objectContaining({ data: named }),
    )
  })
})

describe("the assertion route rule", () => {
  it("a laptop still needs another device", () => {
    expect(() => checkAssertionRoute("laptop", "cross-platform")).not.toThrow()
    for (const attachment of ["platform", undefined] as const) {
      expect(() => checkAssertionRoute("laptop", attachment)).toThrow(
        expect.objectContaining({ code: "passkey.phoneRequired", data: {} }),
      )
    }
  })

  it("a phone takes any answer, including one whose attachment went unreported", () => {
    for (const attachment of ["platform", "cross-platform", undefined] as const) {
      expect(() => checkAssertionRoute("phone", attachment)).not.toThrow()
    }
  })

  it("with the local route allowed, a laptop admits its own passkey but still fails closed on an unnamed route", () => {
    expect(() => checkAssertionRoute("laptop", "platform", true)).not.toThrow()
    expect(() => checkAssertionRoute("laptop", "cross-platform", true)).not.toThrow()
    expect(() => checkAssertionRoute("laptop", undefined, true)).toThrow(
      expect.objectContaining({ code: "passkey.phoneRequired" }),
    )
  })
})

describe("the laptop's own route", () => {
  const managers = ["apple", "gpm"] as const

  it("asks for this device, keeps the default timeout, and steers to it, then to a key", () => {
    expect(requestedAttachment("laptop", true)).toBe("platform")
    expect(requestedAttachment("phone", true)).toBeUndefined()
    expect(creationTimeoutMs("laptop", true)).toBeUndefined()
    expect(creationHintsFor("laptop", undefined, true)).toEqual(["client-device", "security-key"])
    expect(creationHintsFor("laptop", ["client-device"], true)).toEqual(["client-device"])
    expect(creationHintsFor("laptop", null, true)).toBeUndefined()
  })

  it("admits the laptop's own passkey, or a security key", () => {
    expect(() => checkCreationRoute("laptop", "platform", false, undefined, managers)).not.toThrow()
    expect(() =>
      checkCreationRoute("laptop", "cross-platform", true, undefined, managers),
    ).not.toThrow()
  })

  it("refuses another device's answer that is not a key, naming the managers", () => {
    expect(() =>
      checkCreationRoute("laptop", "cross-platform", false, undefined, managers),
    ).toThrow(
      expect.objectContaining({
        code: "passkey.laptopRefused",
        data: { kind: "not-local", tail: "local", managers: "apple,gpm" },
      }),
    )
  })

  it("refuses an unreported attachment with copy that names the managers, not the phone route", () => {
    expect(() => checkCreationRoute("laptop", undefined, false, undefined, managers)).toThrow(
      expect.objectContaining({
        code: "passkey.phoneRequired",
        data: { variant: "local", tail: "local", managers: "apple,gpm" },
      }),
    )
  })
})

describe("hints", () => {
  it("a phone creation names its two admitted classes, whatever the consumer asked for", () => {
    expect(creationHintsFor("phone")).toEqual(["client-device", "security-key"])
    expect(creationHintsFor("phone", ["hybrid"])).toEqual(["client-device", "security-key"])
    expect(creationHintsFor("phone", null)).toEqual(["client-device", "security-key"])
  })

  it("a laptop creation opens on the phone when no route is named, and null sends nothing", () => {
    expect(creationHintsFor("laptop")).toEqual(["hybrid", "security-key"])
    expect(creationHintsFor("laptop", [])).toEqual(["hybrid", "security-key"])
    expect(creationHintsFor("laptop", null)).toBeUndefined()
  })

  it("a laptop always names a security key, after the route it was asked for", () => {
    expect(creationHintsFor("laptop", ["hybrid"])).toEqual(["hybrid", "security-key"])
    expect(creationHintsFor("laptop", ["security-key"])).toEqual(["security-key"])
    expect(creationHintsFor("laptop", ["security-key", "hybrid"])).toEqual([
      "security-key",
      "hybrid",
    ])
    expect(signInHintsFor("laptop", ["hybrid"])).toEqual(["hybrid", "security-key"])
  })

  it("a laptop creation that names a security key may leave the passkey unstored", () => {
    expect(residentKeyFor("laptop", creationHintsFor("laptop"))).toBe("preferred")
    expect(residentKeyFor("laptop", creationHintsFor("laptop", ["client-device"], true))).toBe(
      "required",
    )
    expect(residentKeyFor("laptop", creationHintsFor("laptop", null))).toBe("required")
    expect(residentKeyFor("phone", creationHintsFor("phone"))).toBe("required")
  })

  it("a laptop sign-in names both routes it accepts, since a local answer is refused anyway", () => {
    expect(signInHintsFor("laptop")).toEqual(["hybrid", "security-key"])
  })

  it("a laptop sign-in that admits its own copy opens on this computer, naming a security key only for one", () => {
    expect(signInHintsFor("laptop", undefined, true)).toEqual(["client-device"])
    expect(signInHintsFor("laptop", undefined, true, true)).toEqual([
      "client-device",
      "security-key",
    ])
    expect(signInHintsFor("laptop", ["hybrid"], true)).toEqual(["hybrid", "security-key"])
    expect(signInHintsFor("laptop", null, true)).toBeUndefined()
  })

  it("a phone sign-in sends none: another phone over QR is an answer it accepts", () => {
    expect(signInHintsFor("phone")).toBeUndefined()
    expect(signInHintsFor("phone", ["hybrid"])).toBeUndefined()
    expect(signInHintsFor("phone", null)).toBeUndefined()
  })
})

describe("a chosen key's hints", () => {
  it("name every route when this browser has no record, this computer first", () => {
    expect(chosenKeyHints()).toEqual(EVERY_SIGN_IN_ROUTE)
    expect(chosenKeyHints(["carrier-pigeon"])).toEqual(EVERY_SIGN_IN_ROUTE)
  })

  it("name the routes a record names, in route order rather than the record's sorted order", () => {
    expect(chosenKeyHints(["hybrid", "internal"])).toEqual(["client-device", "hybrid"])
    expect(chosenKeyHints(["internal"])).toEqual(["client-device"])
    expect(chosenKeyHints(["hybrid"])).toEqual(["hybrid"])
    expect(chosenKeyHints(["nfc", "usb"])).toEqual(["security-key"])
    expect(chosenKeyHints(["hybrid", "usb"])).toEqual(["hybrid", "security-key"])
  })

  it("apply on a laptop's local route only, under a consumer's own hints and its suppression", () => {
    const chosen = { transports: ["usb"] }
    expect(signInHintsFor("laptop", undefined, true, false, chosen)).toEqual(["security-key"])
    expect(signInHintsFor("laptop", undefined, true, false, {})).toEqual(EVERY_SIGN_IN_ROUTE)
    expect(signInHintsFor("laptop", undefined, false, false, chosen)).toEqual([
      "hybrid",
      "security-key",
    ])
    expect(signInHintsFor("laptop", ["hybrid"], true, false, chosen)).toEqual([
      "hybrid",
      "security-key",
    ])
    expect(signInHintsFor("laptop", null, true, false, chosen)).toBeUndefined()
    expect(signInHintsFor("phone", undefined, true, false, chosen)).toBeUndefined()
  })
})

describe("the sign-in key choice", () => {
  const signUp = { credentialId: "root", backup: false }
  const backup = { credentialId: "spare", backup: true }

  it("is not offered for an account with one key to ask for", () => {
    expect(signInKeyChoices([])).toBeUndefined()
    expect(signInKeyChoices([signUp])).toBeUndefined()
    expect(signInKeyChoices([signUp, { ...signUp }])).toBeUndefined()
  })

  it("lists the sign-up key first, then the backup, whatever the chain's order", () => {
    expect(signInKeyChoices([backup, signUp])?.map((c) => c.credentialId)).toEqual([
      "root",
      "spare",
    ])
  })

  it("names the provider only where this browser recorded one it can name", () => {
    expect(
      signInKeyChoices([
        { ...signUp, aaguid: APPLE_ICLOUD_AAGUID },
        { ...backup, aaguid: YUBIKEY_5_NFC_AAGUID },
      ]),
    ).toMatchObject([
      { credentialId: "root", provider: providerNameFor(APPLE_ICLOUD_AAGUID) },
      { credentialId: "spare", provider: providerNameFor(YUBIKEY_5_NFC_AAGUID) },
    ])
    expect(signInKeyChoices([signUp, { ...backup, aaguid: ZERO_AAGUID }])?.[1]).toEqual({
      credentialId: "spare",
      label: expect.any(String),
    })
  })

  it("marks the key this browser last opened the wallet with, and keeps the sign-up key first", () => {
    const choices = signInKeyChoices([
      { ...signUp, usedAt: 100 },
      { ...backup, usedAt: 200 },
    ])
    expect(choices?.map((c) => [c.credentialId, c.lastUsed])).toEqual([
      ["root", undefined],
      ["spare", true],
    ])
    expect(signInKeyChoices([{ ...signUp, usedAt: 5 }, backup])?.[0]?.lastUsed).toBe(true)
    expect(signInKeyChoices([signUp, backup])?.some((c) => c.lastUsed)).toBe(false)
  })

  it("numbers the backups when there is more than one", () => {
    const second = { credentialId: "spare-2", backup: true }
    const labels = signInKeyChoices([signUp, backup, second])?.map((c) => c.label) ?? []
    expect(labels).toHaveLength(3)
    expect(new Set(labels).size).toBe(3)
  })
})
