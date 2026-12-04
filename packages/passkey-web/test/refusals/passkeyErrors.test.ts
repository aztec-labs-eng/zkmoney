// @vitest-environment jsdom
import { WalletError } from "@obsidion/core/errors"
import { describe, expect, it, vi } from "vitest"
import {
  BrowserPasskeyCeremony,
  DEFAULT_CEREMONY_TIMING,
} from "../../src/ceremony/passkeyCeremony.js"
import { timerClock } from "../support/clock.js"
import {
  appleRefusedHere,
  backupRefused,
  creationIncomplete,
  deviceBound,
  isExtensionPasskeyError,
  laptopRefused,
  markPasskeyWritten,
  noPrf,
  passkeyWritten,
  phoneRequired,
  phoneUnreachable,
  providerUnsupported,
  relatedOrigin,
  singleSalt,
} from "../../src/refusals/passkeyErrors.js"
import { PROTON_PASS, WINDOWS_HELLO } from "../../src/rules/passkeyProviders.js"
import { MAC_FIREFOX_FLOOR, MAC_SAFARI_FLOOR } from "../../src/browser/passkeyCapabilities.js"
import {
  IOS_PASSKEY_FLOOR,
  MACOS_APPLE_PRF_FLOOR,
  parseUserAgent,
} from "../../src/browser/userAgentInfo.js"
import { windows } from "../support/laptopRows.js"

const BITWARDEN_FRAME =
  "CredentialsContainer.<anonymous> (chrome-extension://nngceckbapebfimnlniiiahkandclblb/content/fido2-page-script.js:1259:27)"
const PAGE_FRAME = "select (https://launch.zk.money/app.js:1:1)"

const thrownAt = (error: Error, frame: string) => {
  error.stack = `${error.name}: ${error.message}\n    at ${frame}`
  return error
}

const iphone = parseUserAgent({
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like " +
    "Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
})
const android = parseUserAgent({
  userAgent:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) " +
    "Chrome/155.0.0.0 Mobile Safari/537.36",
})

const managers = ["gpm", "1password"] as const
/** What a refusal on the laptop's own route carries for `managers`. */
const local = { tail: "local", managers: "gpm,1password" }

describe("the laptop's own route refusals", () => {
  it("names the macOS floor only where Apple Passwords was refused on this computer", () => {
    const apple = laptopRefused("apple", managers)
    expect(apple).toMatchObject({ code: "passkey.laptopRefused" })
    expect(apple.data).toEqual({ kind: "apple", ...local, macosFloor: MACOS_APPLE_PRF_FLOOR })
    expect(appleRefusedHere(apple)).toBe(true)
    const withdrawn = laptopRefused("apple-withdrawn", managers)
    expect(withdrawn.data).toEqual({ kind: "apple-withdrawn", ...local })
    expect(appleRefusedHere(withdrawn)).toBe(false)
    expect(appleRefusedHere(laptopRefused("unnamed", managers))).toBe(false)
    expect(appleRefusedHere({ code: "passkey.noPrf", data: { kind: "apple" } })).toBe(false)
  })

  it("words each other kind apart, naming the row's managers or, with none left, the phone", () => {
    for (const kind of ["unnamed", "windows-hello", "not-local"] as const) {
      expect(laptopRefused(kind, managers).data).toEqual({ kind, ...local })
      expect(laptopRefused(kind).data).toEqual({ kind, tail: "phone" })
    }
  })

  it("names the managers in the row's order", () => {
    expect(deviceBound({ localManagers: ["apple", "gpm", "1password"] }).data).toEqual({
      tail: "local",
      managers: "apple,gpm,1password",
    })
    expect(deviceBound({ localManagers: ["1password", "apple"] }).data?.managers).toBe(
      "1password,apple",
    )
  })

  it("gives the existing refusals a local-route tail built from the managers", () => {
    const options = { localManagers: managers }
    expect(
      providerUnsupported("manager", { providerName: WINDOWS_HELLO, ...options }).data,
    ).toEqual({ kind: "manager", provider: WINDOWS_HELLO, ...local })
    expect(providerUnsupported("manager", { providerName: WINDOWS_HELLO }).data).toEqual({
      kind: "manager",
      provider: WINDOWS_HELLO,
      tail: "managersOrKey",
    })
    for (const refuse of [deviceBound, noPrf, singleSalt]) {
      expect(refuse(options).data).toEqual(local)
      expect(refuse({ localManagers: [] }).data).toEqual({ tail: "phone" })
      expect(refuse().data).toEqual({})
    }
    expect(phoneRequired(options).data).toEqual({ variant: "local", ...local })
    expect(phoneRequired({ localManagers: [] }).data).toEqual({ variant: "local", tail: "phone" })
  })

  it("carries each incomplete creation's kind", () => {
    for (const kind of ["mislabelled", "other-credential", "unverified"] as const) {
      expect(creationIncomplete(kind)).toMatchObject({
        code: "passkey.creationIncomplete",
        data: { kind },
      })
    }
  })
})

describe("the phone refusal", () => {
  it("gives an unnamed sign-up its own words, and a named provider the same on either ceremony", () => {
    expect(phoneRequired({ ceremony: "create" }).data).toEqual({ variant: "create" })
    expect(phoneRequired().data).toEqual({})
    expect(phoneRequired({ ceremony: "sign-in" }).data).toEqual({})
    const named = { variant: "named", provider: "Bitwarden" }
    expect(phoneRequired({ ceremony: "create", providerName: "Bitwarden" }).data).toEqual(named)
    expect(phoneRequired({ providerName: "Bitwarden" }).data).toEqual(named)
  })

  it("words Windows Hello's answer on its own", () => {
    expect(phoneRequired({ ceremony: "create", providerName: WINDOWS_HELLO }).data).toEqual({
      variant: "windowsHello",
      provider: WINDOWS_HELLO,
    })
  })
})

describe("the advice a refusal adds after its words", () => {
  const bitwarden = { advice: "bitwarden", host: "wallet.test.zk.money" } as const
  const samsungPass = { advice: "samsungPass" } as const

  it("follows the phone refusal", () => {
    const options = { ceremony: "create" as const }
    for (const advice of [bitwarden, samsungPass]) {
      expect(phoneRequired({ ...options, advice }).data).toEqual({
        ...phoneRequired(options).data,
        ...advice,
      })
    }
  })

  it("follows the unsupported-provider refusal", () => {
    const options = { providerName: "Bitwarden" }
    for (const advice of [bitwarden, samsungPass]) {
      expect(providerUnsupported("manager", { ...options, advice }).data).toEqual({
        ...providerUnsupported("manager", options).data,
        ...advice,
      })
    }
  })

  it("follows Bitwarden's related-origin refusal", () => {
    expect(relatedOrigin(undefined, { bitwarden: true, advice: bitwarden }).data).toEqual({
      bitwarden: "true",
      ...bitwarden,
    })
  })

  it("tells an iPhone with no key that a Proton Pass passkey cannot open the wallet there", () => {
    expect(noPrf({ signInOnIos: true }).data).toEqual({ advice: "signInOnIos" })
  })
})

describe("the unsupported-provider refusal", () => {
  it("offers a security key off the laptop's own route, and the row's managers on it", () => {
    expect(providerUnsupported("manager").data).toEqual({ kind: "manager", tail: "managersOrKey" })
    expect(providerUnsupported("manager", { providerName: "Bitwarden" }).data).toEqual({
      kind: "manager",
      provider: "Bitwarden",
      tail: "managersOrKey",
    })
    expect(
      providerUnsupported("manager", { providerName: "Bitwarden", localManagers: managers }).data,
    ).toEqual({ kind: "manager", provider: "Bitwarden", ...local })
  })

  it("words a security key outside the measured set on its own", () => {
    expect(providerUnsupported("security-key").data).toEqual({
      kind: "security-key",
      variant: "securityKey",
    })
    expect(providerUnsupported("security-key", { localManagers: managers }).data).toEqual({
      kind: "security-key",
      variant: "securityKey",
      ...local,
    })
  })

  it("gives Proton Pass's iPhone app the refusal it gets elsewhere, and tells the sheet's own option apart on a row that names it", () => {
    const proton = { kind: "manager", provider: PROTON_PASS }
    expect(
      providerUnsupported("manager", { providerName: PROTON_PASS, userAgent: iphone }).data,
    ).toEqual({ ...proton, tail: "managersOrKey" })
    expect(
      providerUnsupported("manager", { providerName: PROTON_PASS, userAgent: android }).data,
    ).toEqual({ ...proton, tail: "managersOrKey" })
    expect(
      providerUnsupported("manager", {
        providerName: PROTON_PASS,
        localManagers: ["gpm", "proton"],
      }).data,
    ).toEqual({ ...proton, variant: "protonSheet", tail: "local", managers: "gpm,proton" })
    expect(
      providerUnsupported("manager", { providerName: PROTON_PASS, localManagers: managers }).data,
    ).toEqual({ ...proton, ...local })
  })
})

describe("the no-key refusal", () => {
  it("names the laptop manager that answered, on either route", () => {
    for (const manager of ["windows_hello", "proton", "gpm"] as const) {
      expect(noPrf({ manager })).toMatchObject({ code: "passkey.noPrf", data: { manager } })
      expect(noPrf({ manager, localManagers: managers }).data).toEqual({ manager, ...local })
    }
  })
})

describe("the browser floors", () => {
  it("names the Mac browsers' floors where a phone is out of reach", () => {
    expect(phoneUnreachable()).toMatchObject({
      code: "passkey.phoneUnreachable",
      data: { variant: "floors", safariFloor: MAC_SAFARI_FLOOR, firefoxFloor: MAC_FIREFOX_FLOOR },
    })
  })

  it("names the iOS floor on a related-origin refusal below it, and keeps the browser's error", () => {
    const cause = new DOMException("x", "SecurityError")
    const below = relatedOrigin(cause, { iosBelowFloor: true })
    expect(below).toMatchObject({
      code: "passkey.relatedOrigin",
      data: { variant: "iosBelowFloor", iosFloor: IOS_PASSKEY_FLOOR },
    })
    expect(below.cause).toBe(cause)
    expect(relatedOrigin(cause).data).toEqual({})
    expect(relatedOrigin(cause, { bitwarden: true }).data).toEqual({ bitwarden: "true" })
    expect(relatedOrigin(cause, { bitwarden: false }).data).toEqual({})
  })
})

describe("isExtensionPasskeyError", () => {
  it.each([
    ["Something went wrong.", BITWARDEN_FRAME],
    ["Unexpected failure", "get@moz-extension://0b6d2f3c/content/fido2-page-script.js:12:3"],
    ["", "get@safari-web-extension://0B6D2F3C/content/fido2-page-script.js:12:3"],
  ])("matches a plain Error %j thrown by an extension script", (message, frame) => {
    expect(isExtensionPasskeyError(thrownAt(new Error(message), frame))).toBe(true)
  })

  it.each([
    ["a page error", thrownAt(new Error("x"), PAGE_FRAME)],
    ["a page error naming an extension", thrownAt(new Error("chrome-extension://x"), PAGE_FRAME)],
    ["a DOMException", thrownAt(new DOMException("x", "NotAllowedError"), BITWARDEN_FRAME)],
    ["a policy refusal", thrownAt(relatedOrigin(undefined), BITWARDEN_FRAME)],
    ["a value with no stack", { name: "Error", message: "x" }],
  ])("rejects %s", (_, error) => {
    expect(isExtensionPasskeyError(error)).toBe(false)
  })

  it("sees the extension's error unchanged after the ceremony rejects", async () => {
    const thrown = thrownAt(new Error("Something went wrong."), BITWARDEN_FRAME)
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { get: vi.fn().mockRejectedValue(thrown) },
    })
    vi.spyOn(document, "hasFocus").mockReturnValue(true)
    const ceremony = new BrowserPasskeyCeremony(timerClock, DEFAULT_CEREMONY_TIMING)
    const error = await ceremony
      .assert({ rpId: "localhost", challenge: new Uint8Array(32) })
      .catch((e) => e)
    expect(error).toBe(thrown)
  })
})

describe("the written mark", () => {
  it("marks an error and gives it back, and reads it on the error or its cause", () => {
    const refusal = relatedOrigin(undefined)
    expect(markPasskeyWritten(refusal)).toBe(refusal)
    expect(passkeyWritten(refusal)).toBe(true)
    expect(passkeyWritten(new Error("wrapped", { cause: refusal }))).toBe(true)
    const browser = new DOMException("Dismissed", "NotAllowedError")
    expect(passkeyWritten(markPasskeyWritten(browser))).toBe(true)
  })

  it("marks nothing by default, and never a value that is not an object", () => {
    expect(passkeyWritten(relatedOrigin(undefined))).toBe(false)
    expect(passkeyWritten(new Error("plain", { cause: new Error("plain too") }))).toBe(false)
    expect(passkeyWritten(undefined)).toBe(false)
    expect(passkeyWritten("NotAllowedError")).toBe(false)
    expect(markPasskeyWritten("x")).toBe("x")
  })
})

describe("the backup refusal", () => {
  const named = { providerName: "Bitwarden" }

  it("picks its sheet's words by kind, provider and device", () => {
    const sheets = [
      [backupRefused("provider", named), "provider"],
      [backupRefused("provider", { ...named, overQr: true }), "providerOverQr"],
      [backupRefused("provider", { providerName: PROTON_PASS, userAgent: iphone }), "provider"],
      [backupRefused("provider", { providerName: PROTON_PASS, userAgent: android }), "provider"],
      [backupRefused("no-prf", named), "noPrf"],
      [
        backupRefused("no-prf", {
          providerName: WINDOWS_HELLO,
          userAgent: windows(undefined, "10.0.0"),
        }),
        "noPrfWindows10",
      ],
      [
        backupRefused("no-prf", { providerName: WINDOWS_HELLO, userAgent: windows() }),
        "noPrfWindowsHello",
      ],
      [backupRefused("no-prf", { providerName: WINDOWS_HELLO }), "noPrfWindowsHello"],
      [backupRefused("key-no-prf"), "keyNoPrf"],
      [backupRefused("unverified"), "unverified"],
      [backupRefused("other-credential"), "otherCredential"],
      [backupRefused("same-manager"), "sameManager"],
    ] as const
    for (const [refusal, variant] of sheets) {
      expect(refusal).toMatchObject({ code: "passkey.backupRefused", data: { variant } })
    }
  })

  it("asks a Proton Pass backup with no key for the app update the sign-up refusal asks for", () => {
    expect(backupRefused("no-prf", { providerName: PROTON_PASS }).data?.variant).toBe("noPrfProton")
    expect(noPrf({ manager: "proton" }).data).toEqual({ manager: "proton", tail: "protonApp" })
  })

  it("carries its kind, and the provider that answered when there is one", () => {
    expect(backupRefused("provider", named).data).toEqual({
      kind: "provider",
      variant: "provider",
      provider: "Bitwarden",
    })
    expect(backupRefused("unverified").data).toEqual({ kind: "unverified", variant: "unverified" })
  })
})

describe("every refusal", () => {
  const refusals = [
    phoneRequired(),
    deviceBound(),
    laptopRefused("unnamed"),
    creationIncomplete("mislabelled"),
    noPrf(),
    providerUnsupported("manager"),
    singleSalt(),
    backupRefused("unverified"),
    phoneUnreachable(),
    relatedOrigin(undefined),
  ]

  it("is a WalletError raised under its own code", () => {
    for (const refusal of refusals) expect(refusal).toBeInstanceOf(WalletError)
    expect(refusals.map((refusal) => refusal.code)).toEqual([
      "passkey.phoneRequired",
      "passkey.deviceBound",
      "passkey.laptopRefused",
      "passkey.creationIncomplete",
      "passkey.noPrf",
      "passkey.providerUnsupported",
      "passkey.singleSalt",
      "passkey.backupRefused",
      "passkey.phoneUnreachable",
      "passkey.relatedOrigin",
    ])
  })

  it("carries strings only in its data, leaving out every option it was not given", () => {
    for (const refusal of [
      ...refusals,
      phoneRequired({ ceremony: "create" }),
      phoneRequired({ ceremony: "sign-in", localManagers: [] }),
      noPrf({ localManagers: [] }),
      providerUnsupported("security-key"),
      relatedOrigin(undefined, { iosBelowFloor: false, bitwarden: false }),
    ]) {
      for (const value of Object.values(refusal.data ?? {})) expect(typeof value).toBe("string")
    }
  })
})
