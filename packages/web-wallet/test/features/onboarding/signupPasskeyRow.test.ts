// @vitest-environment node
// How the signup's passkey cards name a passkey: where it lives, then how far it reaches.
import { describe, expect, it } from "vitest"
import { signupPasskeyRow } from "../../../src/features/onboarding/steps/SignupBackup/signupPasskeyRow"

const ICLOUD = "fbfc3007-154e-4ecc-8c0b-6e020557d7bd"
const GPM = "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4"

describe("signupPasskeyRow", () => {
  it.each([
    ["a security key", { securityKey: true, deviceBound: true }, "Security key", "This key only"],
    [
      "iCloud Keychain",
      { aaguid: ICLOUD, securityKey: false, deviceBound: false },
      "iCloud Keychain",
      "Syncs to your Apple devices",
    ],
    [
      "another synced manager",
      { aaguid: GPM, securityKey: false, deviceBound: false },
      "Google Password Manager",
      "Syncs to your devices",
    ],
    [
      "an unnamed device-bound passkey",
      { securityKey: false, deviceBound: true },
      "This device",
      "This device only",
    ],
  ])("names %s", (_, passkey, name, detail) => {
    expect(signupPasskeyRow(passkey)).toEqual({ name, detail })
  })
})
