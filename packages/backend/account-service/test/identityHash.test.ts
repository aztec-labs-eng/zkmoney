import { describe, expect, it } from "vitest"

import { IdentityHasher } from "../src/stores/identityHash.js"

const ADDR = Buffer.from("00112233445566778899aabbccddeeff00112233", "hex")

describe("IdentityHasher", () => {
  it("is deterministic across instances and produces 32-byte digests from 20-byte input", () => {
    const a = new IdentityHasher("pepper").hash("domain-claims:user-address", ADDR)
    const b = new IdentityHasher("pepper").hash("domain-claims:user-address", ADDR)
    expect(a.equals(b)).toBe(true)
    expect(a.length).toBe(32)
  })

  it("separates domains: same bytes under different labels diverge", () => {
    const hasher = new IdentityHasher("pepper")
    const claim = hasher.hash("domain-claims:user-address", ADDR)
    const quota = hasher.hash("sponsorship-quota:account", ADDR)
    expect(claim.equals(quota)).toBe(false)
  })

  it("refuses an empty pepper", () => {
    expect(() => new IdentityHasher("")).toThrow(/pepper/)
  })
})
