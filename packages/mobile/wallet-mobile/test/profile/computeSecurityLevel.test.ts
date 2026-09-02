import { describe, expect, it } from "vitest"
import { computeSecurityLevel } from "../../src/profile/computeSecurityLevel"

describe("computeSecurityLevel", () => {
  it("returns 'low' when passkey is not enrolled", () => {
    expect(computeSecurityLevel({ passkeyEnrolled: false, secretKeyBackup: true })).toBe("low")
  })

  it("returns 'medium' when passkey is enrolled but the secret key is not backed up", () => {
    expect(computeSecurityLevel({ passkeyEnrolled: true, secretKeyBackup: false })).toBe("medium")
  })

  it("returns 'high' when passkey is enrolled and the secret key is backed up", () => {
    expect(computeSecurityLevel({ passkeyEnrolled: true, secretKeyBackup: true })).toBe("high")
  })

  it("honors a 'high' override when signals would compute to 'medium'", () => {
    expect(computeSecurityLevel({ passkeyEnrolled: true, secretKeyBackup: false }, "high")).toBe(
      "high",
    )
  })

  it("honors a 'medium' override", () => {
    expect(
      computeSecurityLevel({ passkeyEnrolled: false, secretKeyBackup: false }, "medium"),
    ).toBe("medium")
  })

  it("ignores a `null` override (treats as not set)", () => {
    expect(computeSecurityLevel({ passkeyEnrolled: true, secretKeyBackup: true }, null)).toBe(
      "high",
    )
  })
})
