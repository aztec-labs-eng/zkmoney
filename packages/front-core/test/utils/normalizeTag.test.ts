import { describe, expect, it } from "vitest"
import { isValidTag, normalizeTag, validateTag } from "../../src/utils/normalizeTag"

describe("normalizeTag", () => {
  it("strips @, the .zk.money suffix and case", () => {
    expect(normalizeTag("  @Mary.zk.money ")).toBe("mary")
    expect(normalizeTag("Honk-G00se")).toBe("honk-g00se")
  })
})

describe("validateTag", () => {
  it("accepts every X handle shape", () => {
    // X: 1-15 chars of [A-Za-z0-9_], underscores anywhere including the edges.
    for (const handle of ["x", "a1", "honk_the_g00se", "_alice", "bob_", "___", "ABC"]) {
      expect(validateTag(handle), handle).toEqual({ valid: true })
    }
  })

  it("accepts the wallet's own hyphenated generated tags", () => {
    expect(validateTag("honk-goose")).toEqual({ valid: true })
    expect(validateTag("@honk-goose.zk.money")).toEqual({ valid: true })
  })

  it("rejects empty, over-long, and hyphen-edged tags", () => {
    expect(isValidTag("")).toBe(false)
    expect(isValidTag("@.zk.money")).toBe(false)
    expect(isValidTag("a".repeat(33))).toBe(false)
    expect(isValidTag("-alice")).toBe(false)
    expect(isValidTag("alice-")).toBe(false)
  })

  it("rejects characters outside the tag charset", () => {
    for (const tag of ["al ice", "al.ice", "al+ice", "alice!", "aliçe", "al/ice"]) {
      expect(isValidTag(tag), tag).toBe(false)
    }
  })
})
