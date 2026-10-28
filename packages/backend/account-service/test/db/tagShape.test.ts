import { describe, expect, it } from "vitest"

import { isRegistrableTag } from "../../src/db/seed/tagShape.js"

describe("isRegistrableTag", () => {
  it("accepts a bare tag that ENS normalization leaves unchanged", () => {
    for (const tag of ["alice", "well-buffalo", "_bob", "a1"])
      expect(isRegistrableTag(tag)).toBe(true)
  })

  it("rejects tags that pass the charset but not ENS normalization", () => {
    for (const tag of ["bob_smith", "xn--foo", "ab--cd"]) expect(isRegistrableTag(tag)).toBe(false)
  })

  it("rejects tags outside the charset", () => {
    for (const tag of ["", "Alice", "-bob", "bob-", "bob.eth", "a".repeat(64)])
      expect(isRegistrableTag(tag)).toBe(false)
  })
})
