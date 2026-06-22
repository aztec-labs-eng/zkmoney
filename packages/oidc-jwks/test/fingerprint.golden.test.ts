import { Base64 } from "ox"
import { describe, expect, it } from "vitest"
import { deriveJwkId, fingerprint } from "../src/index.js"
import vectors from "./fixtures/jwk-vectors.json"

// (n,e) byte arrays for each fixture key, in declared order.
const inputs = vectors.keys.map((k) => ({
  kid: k.kid,
  n: Base64.toBytes(k.n),
  e: Base64.toBytes(k.e),
}))

// Derived, deduped, sorted lowercase-hex jwk_id set for the whole fixture.
function derivedSet(): string[] {
  const ids = inputs.map((k) => deriveJwkId(k.n, k.e))
  return [...new Set(ids.map((id) => id.toLowerCase()))].sort()
}

describe("fingerprint golden vector", () => {
  it("derives a stable, deduped, sorted jwk_id set", () => {
    const ids = inputs.map((k) => deriveJwkId(k.n, k.e))
    // vector-a and its duplicate-kid copy collapse; vector-b stays distinct.
    expect(ids[0]).toBe(ids[2])
    expect(ids[0]).not.toBe(ids[1])
    expect(derivedSet()).toHaveLength(2)
  })

  it("is order-independent (reordered keys → same fingerprint)", () => {
    const ids = inputs.map((k) => deriveJwkId(k.n, k.e))
    const forward = fingerprint(ids)
    const reversed = fingerprint([...ids].reverse())
    expect(reversed).toBe(forward)
  })

  it("is dedup-independent (duplicate ids → same fingerprint)", () => {
    const ids = inputs.map((k) => deriveJwkId(k.n, k.e))
    const deduped = derivedSet()
    expect(fingerprint(deduped)).toBe(fingerprint(ids))
  })

  it("is case-insensitive over the id hex", () => {
    const ids = inputs.map((k) => deriveJwkId(k.n, k.e))
    const upper = ids.map((id) => id.toUpperCase())
    expect(fingerprint(upper)).toBe(fingerprint(ids))
  })

  it("changes when n/e change under a stable kid", () => {
    const [a] = inputs
    const tweaked = new Uint8Array(a!.n)
    tweaked[tweaked.length - 1] ^= 0x01 // flip a bit in the modulus
    const idA = deriveJwkId(a!.n, a!.e)
    const idTweaked = deriveJwkId(tweaked, a!.e)
    expect(idTweaked).not.toBe(idA)
    expect(fingerprint([idTweaked])).not.toBe(fingerprint([idA]))
  })

  // The pinned cross-process contract. Filled by `tsx test/generate-vectors.ts`
  // after first install; until then GENERATE_PENDING is true and the pins are
  // null. Once pinned, the leaf and the SDK (Unit 2 parity) must reproduce them.
  it("matches the pinned jwk_id set and fingerprint", () => {
    if (vectors.GENERATE_PENDING) {
      expect(vectors.expected.jwkIds).toBeNull()
      return
    }
    const ids = derivedSet()
    expect(ids).toEqual(vectors.expected.jwkIds)
    expect(fingerprint(ids)).toBe(vectors.expected.fingerprint)
  })
})
