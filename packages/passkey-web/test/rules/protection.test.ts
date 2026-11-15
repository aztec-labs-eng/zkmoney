import { describe, expect, it } from "vitest"
import {
  protectionLevel,
  recordProtection,
  type ProtectionLevel,
  type ProtectionRecord,
} from "../../src/rules/protection.js"

describe("protectionLevel", () => {
  it.each<[number, boolean, ProtectionLevel]>([
    [1, true, "poor"],
    [1, false, "good"],
    [2, true, "excellent"],
    [2, false, "excellent"],
    [3, false, "excellent"],
  ])("%i passkey(s), device-bound %s: %s", (passkeys, deviceBound, level) => {
    expect(protectionLevel({ passkeys, deviceBound })).toBe(level)
  })
})

describe("recordProtection", () => {
  const backup = { account: "0xowner", envelope: "0x01" }
  it.each<[string, ProtectionRecord, number, boolean]>([
    ["a passkey on one device", { backupEligible: false }, 1, true],
    ["a synced passkey", { backupEligible: true }, 1, false],
    ["a synced security key by its flag", { backupEligible: true, securityKey: true }, 1, false],
    ["a record without the flag, by the security-key verdict", { securityKey: true }, 1, true],
    ["a record without the flag or the verdict", {}, 1, false],
    [
      "a one-device passkey whose set is one key",
      { backupEligible: false, passkeySet: ["ab"] },
      1,
      true,
    ],
    ["a passkey set of two", { backupEligible: false, passkeySet: ["ab", "cd"] }, 2, true],
    ["a backup this browser wrote", { backupEligible: true, backup }, 2, false],
  ])("%s", (_, record, passkeys, deviceBound) => {
    expect(recordProtection(record)).toEqual({ passkeys, deviceBound })
  })
})
