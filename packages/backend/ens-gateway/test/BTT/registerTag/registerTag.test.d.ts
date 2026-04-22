/**
 * BTT — createRegisterTagRouter POST /
 *
 * Branch Tree Test covering every path through the register-tag route handler:
 *   - Missing / malformed fields (Zod body validation)
 *   - Tag normalization + validation
 *   - Schnorr signature verification (test mode skips)
 *   - App Attest assertion (when enabled + attested)
 *   - Stealth key validation (when provided)
 *   - Registration conflicts (tag taken, account has tag)
 *   - Unexpected errors
 *
 * Schnorr signature verification and stealth key validation are mocked
 * via vi.mock to control outcomes without real cryptographic operations.
 */
export {};
//# sourceMappingURL=registerTag.test.d.ts.map