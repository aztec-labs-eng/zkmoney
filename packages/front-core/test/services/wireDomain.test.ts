import { describe, it, expect } from "vitest"
import { composeWireNameHash, matchWireNameHash } from "../../src/core/services/wireDomain"

// `cast namehash "alice.oxidestaging.eth"` — the byte-exact wire node.
const ALICE_OXIDESTAGING = "0x362ff52ec1322af82c3743567f194601ce6513a0f846f8851a1334e3bdd706cd"

describe("composeWireNameHash", () => {
  it("namehashes <bareTag>.<ensDomain> byte-for-byte", () => {
    expect(composeWireNameHash("alice", "oxidestaging.eth")).toBe(ALICE_OXIDESTAGING)
  })

  it("does not double-append when the tag already carries the wire suffix", () => {
    expect(composeWireNameHash("alice.oxidestaging.eth", "oxidestaging.eth")).toBe(ALICE_OXIDESTAGING)
  })

  it("uses the supplied wire domain, so different domains yield different nodes", () => {
    expect(composeWireNameHash("alice", "oxidestaging.eth")).not.toBe(
      composeWireNameHash("alice", "zk.money"),
    )
  })

  it("rejects an empty tag or empty ensDomain", () => {
    expect(() => composeWireNameHash("", "oxidestaging.eth")).toThrow()
    expect(() => composeWireNameHash("   ", "oxidestaging.eth")).toThrow()
    expect(() => composeWireNameHash("alice", "")).toThrow()
  })
})

const DOMAIN = "oxidestaging.eth"
// Registration hashes the tag as typed, so mixed-case and lowercase registrations are distinct nodes.
const REG_LOWER = composeWireNameHash("alice", DOMAIN)
const REG_MIXED = composeWireNameHash("Alice", DOMAIN)

describe("matchWireNameHash", () => {
  it("matches a lowercase registration from a lowercase candidate", () => {
    expect(matchWireNameHash("alice", DOMAIN, REG_LOWER)).toBe("alice")
  })

  it("matches a mixed-case registration case-preserved, returning the form that hashed", () => {
    const matched = matchWireNameHash("Alice", DOMAIN, REG_MIXED)
    expect(matched).toBe("Alice")
    expect(composeWireNameHash(matched!, DOMAIN)).toBe(REG_MIXED)
  })

  it("matches a lowercase registration from a display-cased candidate", () => {
    expect(matchWireNameHash("Alice", DOMAIN, REG_LOWER)).toBe("alice")
  })

  it("strips a leading @ before either attempt", () => {
    expect(matchWireNameHash("@Alice", DOMAIN, REG_MIXED)).toBe("Alice")
    expect(matchWireNameHash("@BOB", DOMAIN, composeWireNameHash("bob", DOMAIN))).toBe("bob")
  })

  it("trims surrounding whitespace and returns the trimmed form", () => {
    expect(matchWireNameHash(" Alice ", DOMAIN, REG_MIXED)).toBe("Alice")
  })

  it("strips the wire-domain suffix, returning the bare tag rather than the FQDN", () => {
    expect(matchWireNameHash("Alice.oxidestaging.eth", DOMAIN, REG_MIXED)).toBe("Alice")
  })

  it("canonicalizes compound decoration, including a case-folded suffix", () => {
    expect(matchWireNameHash(" @Alice.OXIDESTAGING.ETH ", DOMAIN, REG_MIXED)).toBe("Alice")
  })

  it("trims whitespace exposed by suffix stripping", () => {
    expect(matchWireNameHash("Alice .oxidestaging.eth", DOMAIN, REG_MIXED)).toBe("Alice")
  })

  it("strips the display suffix independently of the wire domain", () => {
    expect(matchWireNameHash("mary.zk.money", DOMAIN, composeWireNameHash("mary", DOMAIN))).toBe(
      "mary",
    )
  })

  it("compares the hash case-insensitively", () => {
    expect(matchWireNameHash("alice", DOMAIN, REG_LOWER.toUpperCase() as `0x${string}`)).toBe(
      "alice",
    )
  })

  it("returns null for empty and missing candidates without throwing", () => {
    expect(matchWireNameHash("", DOMAIN, REG_LOWER)).toBeNull()
    expect(matchWireNameHash("   ", DOMAIN, REG_LOWER)).toBeNull()
    expect(matchWireNameHash(null, DOMAIN, REG_LOWER)).toBeNull()
    expect(matchWireNameHash(undefined, DOMAIN, REG_LOWER)).toBeNull()
  })

  it("returns null for an unrelated tag", () => {
    expect(matchWireNameHash("bob", DOMAIN, REG_LOWER)).toBeNull()
  })

  it("cannot recover a mixed-case registration from a lowercased candidate", () => {
    // A store that lowercases on write has destroyed the information; pinned so the
    // matcher's guarantee is never read as stronger than it is.
    expect(matchWireNameHash("alice", DOMAIN, REG_MIXED)).toBeNull()
  })
})
