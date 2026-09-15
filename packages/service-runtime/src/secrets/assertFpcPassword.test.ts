/**
 * Unit tests for assertFpcPassword — the fail-closed guard that is the PasswordFPC drain boundary.
 * Pure; no env/IO. Every rejection branch is exercised, and the no-leak property (the offending
 * value never appears in the thrown message) is asserted.
 */

import { describe, it, expect } from "vitest"
import {
  assertFpcPassword,
  InvalidFpcPasswordError,
  FPC_PASSWORD_MAX_LENGTH,
} from "./assertFpcPassword.js"

const VALID = "s3cr3t-Passw0rd-never-leak-x12y" // 31 printable-ASCII chars

describe("assertFpcPassword", () => {
  it("returns a valid password unchanged", () => {
    expect(assertFpcPassword(VALID)).toBe(VALID)
  })

  it("accepts a value exactly at the max length", () => {
    const v = "a".repeat(FPC_PASSWORD_MAX_LENGTH)
    expect(assertFpcPassword(v)).toBe(v)
  })

  it("throws InvalidFpcPasswordError on undefined", () => {
    expect(() => assertFpcPassword(undefined)).toThrow(InvalidFpcPasswordError)
    expect(() => assertFpcPassword(undefined)).toThrow(/missing or empty/)
  })

  it("throws on an empty string", () => {
    expect(() => assertFpcPassword("")).toThrow(/missing or empty/)
  })

  it("throws on the Terraform REPLACE placeholder", () => {
    expect(() => assertFpcPassword("REPLACE")).toThrow(/placeholder/)
  })

  it("throws when longer than the str<31> limit", () => {
    expect(() => assertFpcPassword("a".repeat(FPC_PASSWORD_MAX_LENGTH + 1))).toThrow(/too long/)
  })

  it("throws on non-printable / non-ASCII characters", () => {
    expect(() => assertFpcPassword("abcédef")).toThrow(/printable ASCII/)
  })

  it("never includes the offending value in the thrown message", () => {
    // A valid-length, valid-charset-but-placeholder value still must not be echoed.
    const tooLong = "leak-me-leak-me-leak-me-leak-me-X" // 33 chars, triggers length branch
    expect(tooLong.length).toBeGreaterThan(FPC_PASSWORD_MAX_LENGTH)
    try {
      assertFpcPassword(tooLong)
      throw new Error("expected assertFpcPassword to throw")
    } catch (e) {
      const msg = (e as Error).message
      expect(msg).toContain("Invalid FPC_PASSWORD")
      expect(msg).not.toContain(tooLong)
    }
  })
})
