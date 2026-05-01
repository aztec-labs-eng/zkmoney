import { describe, expect, it } from "vitest"
import { computeSecurityLevel } from "../../src/profile/computeSecurityLevel"

describe("computeSecurityLevel", () => {
  it("returns 'low' when passkey is not enrolled", () => {
    expect(
      computeSecurityLevel({ passkeyEnrolled: false, secretKeyBackup: true, signingKeyBackup: true }),
    ).toBe("low")
  })

  it("returns 'low' when passkey is enrolled but neither backup is done", () => {
    expect(
      computeSecurityLevel({
        passkeyEnrolled: true,
        secretKeyBackup: false,
        signingKeyBackup: false,
      }),
    ).toBe("low")
  })

  it("returns 'medium' when passkey + one backup are done", () => {
    expect(
      computeSecurityLevel({
        passkeyEnrolled: true,
        secretKeyBackup: true,
        signingKeyBackup: false,
      }),
    ).toBe("medium")
    expect(
      computeSecurityLevel({
        passkeyEnrolled: true,
        secretKeyBackup: false,
        signingKeyBackup: true,
      }),
    ).toBe("medium")
  })

  it("returns 'high' when passkey + both backups are done", () => {
    expect(
      computeSecurityLevel({
        passkeyEnrolled: true,
        secretKeyBackup: true,
        signingKeyBackup: true,
      }),
    ).toBe("high")
  })

  it("honors a 'high' override when signals would compute to 'low'", () => {
    expect(
      computeSecurityLevel(
        { passkeyEnrolled: true, secretKeyBackup: false, signingKeyBackup: false },
        "high",
      ),
    ).toBe("high")
  })

  it("honors a 'medium' override", () => {
    expect(
      computeSecurityLevel(
        { passkeyEnrolled: false, secretKeyBackup: false, signingKeyBackup: false },
        "medium",
      ),
    ).toBe("medium")
  })

  it("ignores a `null` override (treats as not set)", () => {
    expect(
      computeSecurityLevel(
        { passkeyEnrolled: true, secretKeyBackup: true, signingKeyBackup: true },
        null,
      ),
    ).toBe("high")
  })
})
