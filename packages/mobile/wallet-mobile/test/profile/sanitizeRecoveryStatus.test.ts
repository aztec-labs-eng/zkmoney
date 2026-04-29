import { describe, expect, it } from "vitest"
import { sanitizeRecoveryStatus } from "../../src/profile/sanitizeRecoveryStatus"

describe("sanitizeRecoveryStatus", () => {
  it("passes through progress strings unchanged", () => {
    expect(sanitizeRecoveryStatus("Loading master secret key...")).toBe(
      "Loading master secret key...",
    )
    expect(sanitizeRecoveryStatus("Creating new passkey...")).toBe("Creating new passkey...")
    expect(sanitizeRecoveryStatus("Recovery complete!")).toBe("Recovery complete!")
  })

  it("returns empty for empty input", () => {
    expect(sanitizeRecoveryStatus("")).toBe("")
  })

  it("maps 'Master secret key not available' to support guidance", () => {
    expect(
      sanitizeRecoveryStatus("Recovery failed: Master secret key not available"),
    ).toMatch(/contact support/i)
  })

  it("maps 'SponsorFPC address not found' to temporary-issue message", () => {
    expect(
      sanitizeRecoveryStatus("Recovery failed: SponsorFPC address not found"),
    ).toMatch(/temporary service issue/i)
  })

  it("maps 'wallet not found' to restart guidance", () => {
    expect(sanitizeRecoveryStatus("Recovery failed: wallet not found")).toMatch(/restart the app/i)
  })

  it("maps network-shaped errors to connection guidance", () => {
    expect(sanitizeRecoveryStatus("Recovery failed: network request failed")).toMatch(
      /connection/i,
    )
  })

  it("falls back to generic copy for unknown failures and strips internal details", () => {
    const sanitized = sanitizeRecoveryStatus(
      "Recovery failed: contract revert 0xdeadbeef GasSettings exceeded",
    )
    expect(sanitized).toBe("Recovery failed — please try again.")
    expect(sanitized).not.toMatch(/0xdeadbeef/)
    expect(sanitized).not.toMatch(/GasSettings/)
  })
})
