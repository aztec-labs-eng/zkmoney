/**
 * Test-only App-Attest verifier. The production assertion verifier (cert chain /
 * OID / Apple anchor) is a deferred Q4 port; this stand-in lets the harness drive
 * the non-IS_TEST_MODE gate path — the per-endpoint preimage bind + the monotonic
 * CAS counter — without a real device.
 *
 * Faithful to the one property the gate relies on: an assertion is valid only over
 * the exact clientDataHash the server recomputes. The "assertion" string is
 * `<clientDataHashHex>:<signCount>`, so submitting a different op (→ a different
 * router-computed preimage → a different clientDataHash) fails verification, which
 * is how the harness proves the "op hash mismatch → 401 at the gate" cases.
 */

import { createHash } from "node:crypto"
import type { AppAttestAssertionVerifier } from "../../src/gating/appAttestCredential.js"

export class MockAppAttestVerifier implements AppAttestAssertionVerifier {
  async verifyAssertion(
    _keyId: string,
    assertion: string,
    clientDataHash: Buffer,
  ): Promise<{ signCount: number }> {
    const [hashHex, countRaw] = assertion.split(":")
    if (hashHex !== clientDataHash.toString("hex")) {
      throw new Error("mock app-attest: clientDataHash mismatch")
    }
    return { signCount: Number(countRaw) }
  }
}

/** Builds the matching `x-app-attest-assertion` header value for a preimage. */
export function mockAssertion(preimage: string, signCount: number): string {
  const clientDataHash = createHash("sha256").update(preimage).digest("hex")
  return `${clientDataHash}:${signCount}`
}
