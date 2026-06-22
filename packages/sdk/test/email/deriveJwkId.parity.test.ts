/**
 * Cross-package parity: SDK `PublicKeyRegistry.deriveJwkId` ↔ `@obsidion/oidc-jwks`.
 *
 * The leaf carries its OWN copy of `deriveJwkId` (+ `BigNumParamGen`) so the SDK-free probe
 * Lambda can import it without dragging in `@aztec/*`. That copy MUST never drift from the
 * SDK's original. This test pins them together against the shared golden fixture
 * (`packages/oidc-jwks/test/fixtures/jwk-vectors.json`) — the same vector the leaf's
 * `fingerprint.golden.test.ts` asserts — so a one-sided change to either derivation fails.
 *
 * No SDK source change and no new SDK dependency: we call the existing public async
 * `deriveJwkId` method on a bare `PublicKeyRegistry` instance (no fetch, no PXE, no sandbox).
 * Mirrors the connect-codec shared-golden-vector pattern (multiple copies, one vector).
 */

import { createHash } from "node:crypto"
import { describe, it, expect } from "vitest"
import { Base64 } from "ox"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistry"
import vectors from "../../../oidc-jwks/test/fixtures/jwk-vectors.json"

// (n,e) byte arrays for each fixture key, in declared order — identical to the leaf's setup.
const inputs = vectors.keys.map((k) => ({
  kid: k.kid,
  n: Base64.toBytes(k.n),
  e: Base64.toBytes(k.e),
}))

// Canonical fingerprint, computed exactly as the leaf's `fingerprint`:
// SHA-256 over the sorted, deduped, lowercased-hex id set joined by newlines.
function fingerprint(jwkIds: string[]): string {
  const normalized = [...new Set(jwkIds.map((id) => id.toLowerCase()))].sort()
  return createHash("sha256").update(normalized.join("\n")).digest("hex")
}

async function sdkDeriveAll(pkr: PublicKeyRegistry): Promise<`0x${string}`[]> {
  return Promise.all(inputs.map((k) => pkr.deriveJwkId(k.n, k.e)))
}

function sdkDerivedSet(ids: `0x${string}`[]): string[] {
  return [...new Set(ids.map((id) => id.toLowerCase()))].sort()
}

describe("deriveJwkId parity (SDK ↔ @obsidion/oidc-jwks)", () => {
  const pkr = new PublicKeyRegistry()

  // Always runs (pre- and post-generation): the SDK derivation is deterministic and produces
  // the leaf-style deduped/sorted set. vector-a and its duplicate-kid copy collapse to one id;
  // vector-b is distinct → exactly 2 ids. This makes the suite meaningful before the fixture
  // is pinned.
  it("SDK derivation is deterministic and matches the leaf-style set shape", async () => {
    const ids = await sdkDeriveAll(pkr)
    const again = await sdkDeriveAll(pkr)
    expect(again).toEqual(ids)

    // duplicate (same n/e, different kid) collapses; vector-b stays distinct.
    expect(ids[0]).toBe(ids[2])
    expect(ids[0]).not.toBe(ids[1])
    expect(sdkDerivedSet(ids)).toHaveLength(2)
  })

  // The pinned cross-process contract. Guarded by GENERATE_PENDING exactly as the leaf's
  // fingerprint.golden.test.ts: null/no-op until `tsx test/generate-vectors.ts` fills the
  // fixture, then enforces that the SDK reproduces the leaf's pinned values byte-for-byte.
  it("matches the pinned jwk_id set and fingerprint", async () => {
    if (vectors.GENERATE_PENDING) {
      expect(vectors.expected.jwkIds).toBeNull()
      return
    }
    const ids = sdkDerivedSet(await sdkDeriveAll(pkr))
    expect(ids).toEqual(vectors.expected.jwkIds)
    expect(fingerprint(ids)).toBe(vectors.expected.fingerprint)
  })
})
