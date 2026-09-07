/** One refusal row per policy error, the two that offer no retry, and a consumer's own rows. */
import { describe, expect, it } from "vitest"
import * as errors from "../src/policy/passkeyErrors.js"
import {
  IOS_FLOOR_COPY,
  PHONE_STEPS_COPY,
  REFUSAL_FALLBACK,
  REFUSAL_ROWS,
  refusalFor,
} from "../src/policy/refusalCopy.js"

const POLICY_ERRORS = [
  errors.PhoneRequiredError,
  errors.LocalPasskeyRequiredError,
  errors.DeviceBoundPasskeyError,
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
    expect(refusalFor(new errors.UnsupportedProviderError("Acme")).title).toContain(
      "isn't supported",
    )
    // NoPrfError and SingleSaltProviderError share one title; every other error has its own.
    expect(titles.size).toBe(POLICY_ERRORS.length - 1)
  })

  it("has a row for every policy error name and nothing else", () => {
    const names = [
      ...POLICY_ERRORS.map((Ctor) => new Ctor().name),
      new errors.UnsupportedProviderError("Acme").name,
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
  it("carries the two phone steps, a caption and both labels", () => {
    expect(PHONE_STEPS_COPY.steps).toHaveLength(2)
    expect(PHONE_STEPS_COPY.steps[1]).toContain("QR code")
    expect(PHONE_STEPS_COPY.caption).toContain("passkey")
    expect(PHONE_STEPS_COPY.continueLabel).toBe("Continue with your phone")
    expect(PHONE_STEPS_COPY.cancelLabel).toBe("Cancel")
  })

  it("names the iOS floor", () => {
    expect(IOS_FLOOR_COPY).toContain("18.4")
  })

  it("offers security-key steps where no other device can be reached", () => {
    const { noPhone } = PHONE_STEPS_COPY
    expect(noPhone.steps).toHaveLength(2)
    const shown = [...noPhone.steps, noPhone.caption, noPhone.continueLabel].join(" ")
    expect(shown).toMatch(/security key/i)
    // Nothing here may send the user to a phone or a QR code: neither is reachable.
    expect(shown).not.toMatch(/phone|QR/i)
  })

  it("names both routes when the wrong device answered", () => {
    expect(REFUSAL_ROWS.PhoneRequiredError!.title).toContain("security key")
    expect(new errors.PhoneRequiredError().message).toMatch(/security key/)
  })
})
