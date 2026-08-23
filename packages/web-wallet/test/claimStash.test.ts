import { describe, expect, it } from "vitest"
import { clearClaimStash, peekClaimStash, stashClaimLink } from "../src/features/paylink/claimStash"

function fakeStore() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  }
}

describe("claimStash", () => {
  it("peek is non-destructive; clear removes", () => {
    const store = fakeStore()
    expect(peekClaimStash(store)).toBeNull()
    stashClaimLink("abc123", store)
    expect(peekClaimStash(store)).toBe("abc123")
    expect(peekClaimStash(store)).toBe("abc123")
    clearClaimStash(undefined, store)
    expect(peekClaimStash(store)).toBeNull()
  })

  it("a scoped clear leaves a different stashed link alone", () => {
    const store = fakeStore()
    stashClaimLink("linkB", store)
    clearClaimStash("linkA", store)
    expect(peekClaimStash(store)).toBe("linkB")
    clearClaimStash("linkB", store)
    expect(peekClaimStash(store)).toBeNull()
  })
})
