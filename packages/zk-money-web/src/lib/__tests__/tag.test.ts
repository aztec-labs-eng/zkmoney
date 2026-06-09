import { describe, it, expect } from "vitest"
import { normalizeTag, validateTag, TAG_REGEX } from "../tag"

describe("normalizeTag", () => {
  it("lowercases and trims", () => {
    expect(normalizeTag("  Alice  ")).toBe("alice")
  })
  it("strips a leading @", () => {
    expect(normalizeTag("@alice")).toBe("alice")
  })
  it("strips a trailing .zk.money", () => {
    expect(normalizeTag("@alice.zk.money")).toBe("alice")
  })
})

describe("validateTag", () => {
  it("accepts a normal tag", () => {
    expect(validateTag("alice")).toEqual({ valid: true })
    expect(validateTag("a1-b2")).toEqual({ valid: true })
  })
  it("rejects underscores (gateway regex is hyphen-only, unlike the mobile QR parser)", () => {
    expect(validateTag("al_ice").valid).toBe(false)
  })
  it("rejects too short / too long", () => {
    expect(validateTag("ab").valid).toBe(false)
    expect(validateTag("a".repeat(33)).valid).toBe(false)
  })
  it("rejects leading/trailing hyphens", () => {
    expect(validateTag("-alice").valid).toBe(false)
    expect(validateTag("alice-").valid).toBe(false)
  })
})

describe("TAG_REGEX lockstep", () => {
  it("matches the gateway shared.ts source byte-for-byte", () => {
    // Pin: if the gateway's TAG_REGEX changes, this must change with it.
    expect(TAG_REGEX.source).toBe("^[a-z0-9]([a-z0-9-]*[a-z0-9])?$")
  })
})
