/**
 * App Attest Integration Test
 *
 * Full HTTP flow exercising App Attest with a mock root CA:
 *   1. Register a user via POST /register-tag (real Schnorr signature)
 *   2. Attest a device via POST /attest-key (synthetic CBOR attestation, verified against test CA)
 *   3. Verify assertion enforcement on PUT /update-tag
 *   4. Verify counter replay rejection
 *
 * Requires a running Postgres instance.
 */
export {};
//# sourceMappingURL=appAttest.test.d.ts.map