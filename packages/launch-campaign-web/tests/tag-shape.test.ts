import { describe, expect, it } from "vitest"
import { isBareTag } from "../src/tagShape"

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
