import { describe, expect, it } from "vitest"
import { bareTagError, isBareTag } from "../src/tagShape"

describe("isBareTag", () => {
  it("accepts ordinary picks", () => {
    for (const tag of ["alice", "bob123", "honk-goose", "abc--de", "a".repeat(30)]) {
      expect(isBareTag(tag), tag).toBe(true)
    }
  })

  it("rejects the shapes the campaign never offered", () => {
    for (const tag of ["ab", "a".repeat(31), "-alice", "alice-", "bob_smith", "Alice", "al ice"]) {
      expect(isBareTag(tag), tag).toBe(false)
    }
  })

  /** The label the wire nameHash commits to, and nothing downstream re-checks it. */
  it("rejects a label extension the charset alone would allow", () => {
    for (const tag of ["xn--foo", "ab--cd", "he--llo", "0x--ab"]) {
      expect(isBareTag(tag), tag).toBe(false)
    }
  })
})

describe("bareTagError", () => {
  it("says nothing about a tag that passes", () => {
    expect(bareTagError("alice")).toBeUndefined()
  })

  it("gives the one reason, not the rulebook", () => {
    expect(bareTagError("al")).toBe("At least 3 characters")
    expect(bareTagError("a".repeat(31))).toBe("At most 30 characters")
    expect(bareTagError("bob_smith")).toBe("Letters, numbers and hyphens only")
    expect(bareTagError("al ice")).toBe("Letters, numbers and hyphens only")
    expect(bareTagError("-alice")).toBe("No leading or trailing hyphen")
    expect(bareTagError("alice-")).toBe("No leading or trailing hyphen")
    expect(bareTagError("xn--foo")).toBe("No double hyphen in the 3rd and 4th place")
  })
})
