/**
 * BTT — createAttestKeyRouter POST /
 *
 * Branch Tree Test covering every path through the attest-key route handler:
 *   - Missing / empty fields (including taggingPublicKey)
 *   - Malformed fields (l2Address, taggingPublicKey, keyId, attestation)
 *   - Test mode path (register succeeds / throws)
 *   - Production path (verify null / throws / succeeds → register succeeds / throws)
 *
 * All dependencies are mocked — no DB or external services required.
 */
export {};
//# sourceMappingURL=attestKey.test.d.ts.map