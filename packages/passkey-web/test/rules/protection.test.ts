import { describe, expect, it } from "vitest"
import { protectionLevel, type ProtectionLevel } from "../../src/rules/protection.js"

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
