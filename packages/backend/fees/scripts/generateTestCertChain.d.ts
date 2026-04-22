#!/usr/bin/env npx tsx
/**
 * Generate a self-signed test certificate chain and Apple App Attest attestation objects.
 *
 * Produces JSON fixture files in test/appAttest/fixtures/:
 *   - test-root-ca.json          (DER-encoded root CA as number array)
 *   - test-attestation-valid.json
 *   - test-attestation-wrong-nonce.json
 *   - test-attestation-bad-chain.json
 *
 * Usage: npx tsx packages/backend/fees/scripts/generateTestCertChain.ts
 */
export {};
//# sourceMappingURL=generateTestCertChain.d.ts.map