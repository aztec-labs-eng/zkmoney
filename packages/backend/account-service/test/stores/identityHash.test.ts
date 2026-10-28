import { describe, expect, it } from "vitest"

import { IdentityHasher } from "../../src/stores/identityHash.js"

const ADDR = Buffer.from("00112233445566778899aabbccddeeff00112233", "hex")

describe("IdentityHasher", () => {
  it("is deterministic across instances and produces 32-byte digests from 20-byte input", () => {
    const a = new IdentityHasher("pepper").hash("domain-claims:user-address", ADDR)
    const b = new IdentityHasher("pepper").hash("domain-claims:user-address", ADDR)
    expect(a.equals(b)).toBe(true)
    expect(a.length).toBe(32)
  })

  it("separates domains: the same bytes under a different pepper diverge", () => {
    const a = new IdentityHasher("pepper-a").hash("domain-claims:user-address", ADDR)
    const b = new IdentityHasher("pepper-b").hash("domain-claims:user-address", ADDR)
    expect(a.equals(b)).toBe(false)
  })

  it("separates the stored-claim and request-log digest spaces", () => {
    const hasher = new IdentityHasher("pepper")
    const stored = hasher.hash("domain-claims:user-address", ADDR)
    const logged = hasher.hash("request-log:credential-subject", ADDR)
    expect(stored.equals(logged)).toBe(false)
  })

  it("refuses an empty pepper", () => {
    expect(() => new IdentityHasher("")).toThrow(/pepper/)
  })
})
