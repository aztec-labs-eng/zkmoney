// Cross-package parity: the leaf's copy of deriveJwkId (+ BigNumParamGen) — carried so the
// SDK-free probe Lambda avoids @aztec/* — must never drift from the SDK's
// PublicKeyRegistry.deriveJwkId. Both are pinned against the shared golden fixture
// (packages/oidc-jwks/test/fixtures/jwk-vectors.json).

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

// Mirror of the leaf's fingerprint; the golden vector keeps them equal.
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

  // SDK derivation is deterministic and yields the leaf-style deduped/sorted set: vector-a + its
  // duplicate-kid copy collapse, vector-b stays distinct → 2 ids.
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
