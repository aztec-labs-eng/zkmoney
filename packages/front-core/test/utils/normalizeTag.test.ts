import { describe, expect, it } from "vitest"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { isTagShape, isValidTag, normalizeTag, validateTag } from "../../src/utils/normalizeTag"

describe("normalizeTag", () => {
  it("strips @, the .zk.money suffix and case", () => {
    expect(normalizeTag("  @Mary.zk.money ")).toBe("mary")
    expect(normalizeTag("Honk-G00se")).toBe("honk-g00se")
  })
})

describe("validateTag", () => {
  it("accepts short alphanumerics and a leading underscore run", () => {
    for (const tag of ["x", "a1", "_alice", "___", "ABC"]) {
      expect(validateTag(tag), tag).toEqual({ valid: true })
    }
  })

  it("accepts the wallet's own hyphenated generated tags", () => {
    expect(validateTag("honk-goose")).toEqual({ valid: true })
    expect(validateTag("@honk-goose.zk.money")).toEqual({ valid: true })
  })

  it("rejects empty, over-long, and hyphen-edged tags", () => {
    expect(isValidTag("")).toBe(false)
    expect(isValidTag("@.zk.money")).toBe(false)
    expect(isValidTag("a".repeat(MAX_TAG_LENGTH + 1))).toBe(false)
    expect(isValidTag("-alice")).toBe(false)
    expect(isValidTag("alice-")).toBe(false)
  })

  it("rejects characters outside the tag charset", () => {
    for (const tag of ["al ice", "al.ice", "al+ice", "alice!", "aliçe", "al/ice"]) {
      expect(isValidTag(tag), tag).toBe(false)
    }
  })

  it("rejects an underscore past the leading run, naming it", () => {
    for (const tag of ["honk_the_g00se", "bob_", "a_b"]) {
      expect(validateTag(tag), tag).toEqual({
        valid: false,
        error: "Underscores only at the start",
      })
    }
  })
})

/**
 * The charset can spell labels ENSIP-15 rejects, and a claim on one lands under a node no ENS
 * client resolves. These are the shapes that reach the normalizer rather than the charset.
 */
describe("isTagShape", () => {
  it("rejects a label extension", () => {
    for (const tag of ["xn--foo", "ab--cd", "he--llo", "0x--ab"]) {
      expect(isTagShape(tag), tag).toBe(false)
    }
    // Only the 3rd and 4th position are fenced.
    expect(isTagShape("a--bc")).toBe(true)
    expect(isTagShape("abc--de")).toBe(true)
  })

  it("rejects an underscore past the leading run", () => {
    expect(isTagShape("bob_smith")).toBe(false)
    expect(isTagShape("_alice")).toBe(true)
  })

  it("rejects a tag the normalizer would rewrite rather than folding it", () => {
    expect(isTagShape("Alice")).toBe(false)
  })
})
