/** One refusal row per policy error, the two that offer no retry, and a consumer's own rows. */
import { describe, expect, it } from "vitest"
import * as errors from "../src/policy/passkeyErrors.js"
import {
  IOS_FLOOR_COPY,
  MISMATCH_COPY,
  PHONE_STEPS_COPY,
  REFUSAL_FALLBACK,
  REFUSAL_ROWS,
  SIGN_IN_SHEET_COPY,
  createStepsFor,
  refusalFor,
  stepsCopyFor,
} from "../src/policy/refusalCopy.js"
import type { PhoneReach } from "../src/policy/passkeyCapabilities.js"
import { IOS_PASSKEY_FLOOR, type OsFamily } from "../src/policy/userAgentInfo.js"

const POLICY_ERRORS = [
  errors.PhoneRequiredError,
  errors.LocalPasskeyRequiredError,
  errors.DeviceBoundPasskeyError,
  errors.IncompleteCreationError,
  errors.NoPrfError,
  errors.SingleSaltProviderError,
  errors.NoWalletForPasskeyError,
  errors.PhoneUnreachableError,
  errors.RotatedCredentialError,
  errors.AmbiguousPasskeyError,
]

describe("refusalFor", () => {
  it("names every policy error with its own title", () => {
    const titles = new Set<string>()
    for (const Ctor of POLICY_ERRORS) {
      const row = refusalFor(new Ctor())
      expect(row.title).not.toBe(refusalFor({ name: "SomethingElse" }).title)
      titles.add(row.title)
    }
    expect(refusalFor(new errors.UnsupportedProviderError("manager")).title).toContain(
      "isn't supported",
    )
    // NoPrfError and SingleSaltProviderError share one title; every other error has its own.
    expect(titles.size).toBe(POLICY_ERRORS.length - 1)
  })

  it("has a row for every policy error name and nothing else", () => {
    const names = [
      ...POLICY_ERRORS.map((Ctor) => new Ctor().name),
      new errors.UnsupportedProviderError("manager").name,
      new errors.SecurityKeyNoPrfError().name,
      new errors.SecurityKeyRequiredError().name,
      new errors.RelatedOriginPasskeyError().name,
    ]
    expect(Object.keys(REFUSAL_ROWS).sort()).toEqual(names.sort())
  })

  it("offers no retry where another attempt cannot help", () => {
    expect(refusalFor(new errors.RotatedCredentialError()).retry).toBe(false)
    expect(refusalFor(new errors.AmbiguousPasskeyError()).retry).toBe(false)
    expect(refusalFor(new errors.PhoneRequiredError()).retry).toBe(true)
    expect(refusalFor({ name: "error" })).toBe(REFUSAL_FALLBACK)
  })

  it("takes a consumer's rows for its own errors and lets them override shared ones", () => {
    const mismatch = { title: "This passkey opens a different account", retry: true }
    const noAccount = {
      title: "No campaign account for this passkey",
      retry: true,
      message: "Create an account first.",
    }
    const extra = { PasskeyMismatchError: mismatch, NoWalletForPasskeyError: noAccount }
    expect(refusalFor({ name: "PasskeyMismatchError" }, extra)).toBe(mismatch)
    expect(refusalFor(new errors.NoWalletForPasskeyError(), extra)).toBe(noAccount)
    expect(refusalFor(new errors.PhoneRequiredError(), extra)).toBe(REFUSAL_ROWS.PhoneRequiredError)
    expect(refusalFor({ name: "PasskeyMismatchError" })).toBe(REFUSAL_FALLBACK)
  })
})

describe("copy", () => {
  it("carries the two creation steps, a caption and a cancel, naming both routes", () => {
    expect(PHONE_STEPS_COPY.caption).toContain("passkey")
    expect(PHONE_STEPS_COPY.cancelLabel).toBe("Cancel")
    expect(PHONE_STEPS_COPY.createSteps).toHaveLength(2)
    // A laptop cannot tell where the passkey will live, so neither route may be the only one offered.
    const shown = [...PHONE_STEPS_COPY.createSteps, PHONE_STEPS_COPY.caption].join(" ")
    expect(shown).toMatch(/phone/i)
    expect(shown).toMatch(/security key/i)
  })

  it("never asks a user who is signing up for the passkey they signed up with", () => {
    const { createSteps, noPhone } = PHONE_STEPS_COPY
    expect([...createSteps, ...noPhone.createSteps].join(" ")).not.toMatch(
      /signed up with|holds your passkey/i,
    )
  })

  it("offers one button per route a laptop may take, each with the hint that opens it", () => {
    expect(PHONE_STEPS_COPY.routes.map((route) => route.hint)).toEqual(["hybrid", "security-key"])
    expect(PHONE_STEPS_COPY.routes[0]!.label).toMatch(/QR/i)
    expect(PHONE_STEPS_COPY.routes[1]!.label).toMatch(/security key/i)
    // The browser this cannot reach a phone has one route, so it gets one button.
    expect(PHONE_STEPS_COPY.noPhone.routes.map((route) => route.hint)).toEqual(["security-key"])
  })

  it("the sign-in sheet names one action and promises no device", () => {
    expect(SIGN_IN_SHEET_COPY.title).toBe("Sign in")
    expect(SIGN_IN_SHEET_COPY.continueLabel).toBe("Continue")
    expect(SIGN_IN_SHEET_COPY.cancelLabel).toBe("Cancel")
    // The browser's chooser lists whatever holds the passkey, so the sheet must not steer to one.
    expect(SIGN_IN_SHEET_COPY.subtitle).toMatch(/passkey/i)
    expect(SIGN_IN_SHEET_COPY.subtitle).not.toMatch(/phone|security key|this computer|QR/i)
  })

  it("the mismatch verdicts: the certain wrong key has no retry and points at Show passkeys; the weaker one keeps retry", () => {
    // The same copy would answer a retry; another device is picked in the browser's full chooser.
    expect(MISMATCH_COPY["wrong-key"].retry).toBe(false)
    expect(MISMATCH_COPY["wrong-key"].message).toMatch(/wrong key/i)
    expect(MISMATCH_COPY["wrong-key"].message).toMatch(/Show passkeys/)
    // The phone route is the QR code; the card says so, since the prompt's own labels do not.
    expect(MISMATCH_COPY["wrong-key"].message).toMatch(/phone \(scan the QR code with it\)/i)
    expect(MISMATCH_COPY["wrong-key"].message).toMatch(/security key/i)
    expect(MISMATCH_COPY["not-reproduced"].retry).toBe(true)
  })

  it("names the iOS floor and the two ways past it, and blames nothing else", () => {
    expect(IOS_FLOOR_COPY).toContain(`iOS ${IOS_PASSKEY_FLOOR} or later`)
    expect(IOS_FLOOR_COPY).toContain("Update iOS")
    expect(IOS_FLOOR_COPY).toContain("another device")
    expect(IOS_FLOOR_COPY).not.toMatch(/bug|extension|another browser/i)
  })

  it("offers security-key steps where no phone can be reached", () => {
    const { noPhone } = PHONE_STEPS_COPY
    expect(noPhone.createSteps).toHaveLength(2)
    // What the user is told to do may not name a route this browser lacks; the caption may still
    // explain why the phone is out.
    const todo = [
      noPhone.hero.title,
      ...noPhone.createSteps,
      ...noPhone.routes.map((route) => route.label),
    ].join(" ")
    expect(todo).toMatch(/security key/i)
    expect(todo).not.toMatch(/scan|QR|phone/i)
    expect(noPhone.caption).toMatch(/only copy/i)
    // Says what to do when the passkey is on a phone this computer cannot reach, rather than
    // claiming a key holds this wallet's key when it may not.
    expect(noPhone.caption).toMatch(/if a phone holds your passkey/i)
    expect(noPhone.hero.glyph).toBe("security-key")
  })

  it("names the device to fetch above the steps, for readers who skim", () => {
    expect(PHONE_STEPS_COPY.hero.glyph).toBe("phone")
    // The hero is the loudest line on the sheet, so it may not name one route when both are open.
    expect(PHONE_STEPS_COPY.hero.title).toMatch(/phone/i)
    expect(PHONE_STEPS_COPY.hero.title).toMatch(/security key/i)
  })

  it("a laptop creation's lines say what to do in the prompt, then what not to let answer", () => {
    const [todo, avoid] = createStepsFor("ok", "macos")
    expect(todo).toMatch(/choose your phone and scan the QR code/)
    expect(todo).toMatch(/security key/)
    expect(avoid).toBe("Don't let this computer or a password manager on it save the passkey.")
    // Where the browser may still reach a phone, the lines are the same.
    expect(createStepsFor("unknown", "macos")).toEqual(createStepsFor("ok", "macos"))
    // Windows' own prompt calls this computer's passkey Windows Hello.
    expect(createStepsFor("ok", "windows")).toEqual([todo, PHONE_STEPS_COPY.windowsCreateStep])
    expect(PHONE_STEPS_COPY.windowsCreateStep).toMatch(/this computer \(Windows Hello\)/)
  })

  it("a laptop that can't reach a phone is told to use its key, and one below the floor to update", () => {
    for (const os of ["macos", "windows", "linux"] as const) {
      const lines = createStepsFor("no-hybrid", os)
      expect(lines[0]).toMatch(/security key/)
      expect(lines.join(" ")).not.toMatch(/scan|QR|phone/i)
    }
    expect(createStepsFor("no-hybrid", "windows")[1]).toBe(PHONE_STEPS_COPY.windowsCreateStep)
    // A browser below the floor is refused before any prompt, on every route and whatever it runs
    // on, so its one line names no route.
    for (const os of ["macos", "windows"] as const) {
      expect(createStepsFor("below-floor", os)).toEqual([PHONE_STEPS_COPY.belowFloor])
    }
    expect(PHONE_STEPS_COPY.belowFloor).toMatch(/^This browser can't create a wallet passkey\./)
    expect(PHONE_STEPS_COPY.belowFloor).not.toMatch(/phone|QR|security key/i)
  })

  it("every browser that may reach a prompt is warned off this computer, and only this computer", () => {
    const reaches: PhoneReach[] = ["ok", "unknown", "no-hybrid"]
    // A phone can be read as a laptop (desktop mode, a tablet), so every family is covered.
    const families: OsFamily[] = [
      "ios",
      "macos",
      "android",
      "windows",
      "linux",
      "chromeos",
      "unknown",
    ]
    for (const reach of reaches) {
      for (const os of families) {
        const lines = createStepsFor(reach, os)
        expect(lines).toHaveLength(2)
        for (const line of lines) {
          if (/password manager/.test(line)) expect(line).toMatch(/this computer/)
          expect(/Windows Hello/.test(line)).toBe(os === "windows" && line === lines[1])
        }
        // The passkey, named: after "a security key" a bare "it" would read as the key.
        expect(lines[1]).toMatch(/^Don't let this computer .* save the passkey\.$/)
      }
    }
  })

  it("picks the steps from what the browser said about reaching a phone", () => {
    expect(stepsCopyFor("no-hybrid")).toBe(PHONE_STEPS_COPY.noPhone)
    for (const reach of ["ok", "unknown", "below-floor"] as const) {
      expect(stepsCopyFor(reach)).toBe(PHONE_STEPS_COPY)
    }
  })

  it("names both routes when the wrong device answered", () => {
    expect(REFUSAL_ROWS.PhoneRequiredError!.title).toContain("security key")
    expect(new errors.PhoneRequiredError().message).toMatch(/security key/)
  })

  it("tells a sign-up where to create its passkey, and a sign-in which phone holds it", () => {
    const signUp = new errors.PhoneRequiredError("create")
    expect(signUp.name).toBe("PhoneRequiredError")
    expect(refusalFor(signUp)).toBe(REFUSAL_ROWS.PhoneRequiredError)
    expect(signUp.message).toMatch(/^To sign up on this computer, create your passkey on/)
    expect(signUp.message).toMatch(/When you try again/)
    // The browser may not have said which device answered, and it may not reach a phone at all.
    expect(signUp.message).toMatch(/If a QR code appears, scan it with your phone/)
    expect(signUp.message).toMatch(/security key/)
    // No passkey exists yet, the retry button differs by screen, and this computer's own passkey
    // is fine for signing in later.
    expect(signUp.message).not.toMatch(/holds your passkey|signed up with|can't use|Select/)
    // A password manager on the phone is accepted, so every one named is this computer's.
    const managers = signUp.message.split(". ").filter((s) => /password manager/.test(s))
    expect(managers.length).toBeGreaterThan(0)
    for (const sentence of managers) expect(sentence).toMatch(/this computer/)
    expect(new errors.PhoneRequiredError().message).toMatch(/the phone that holds your passkey/)
  })

  it("tells an unsupported key from an unsupported manager", () => {
    // The orphan a key just wrote lives on the key, so the two refusals cannot share advice.
    const key = new errors.UnsupportedProviderError("security-key")
    expect(key.message).toMatch(/YubiKey 5/)
    expect(key.message).toMatch(/FIDO2/)
    const manager = new errors.UnsupportedProviderError("manager", {
      providerName: "Bitwarden",
      keyOfferable: true,
    })
    expect(manager.message).toMatch(/^Bitwarden/)
    expect(manager.message).toMatch(/security key/)
    expect(manager.providerName).toBe("Bitwarden")
    // A caller that says a key cannot be offered gets no mention of one.
    const noKey = new errors.UnsupportedProviderError("manager", { keyOfferable: false })
    expect(noKey.message).toMatch(/^This passkey manager/)
    expect(noKey.message).not.toMatch(/security key/)
  })
})
