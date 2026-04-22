/**
 * BTT — createUpdateTagRouter PUT /
 *
 * Branch Tree Test covering every path through the update-tag route handler:
 *   - Missing / malformed fields (Zod body validation with tag normalization)
 *   - Owner lookup (not found)
 *   - Schnorr signature verification (test mode skips)
 *   - App Attest assertion (when enabled + attested)
 *   - Update conflicts (not owner, edit limit, tag taken)
 *   - Unexpected errors
 */
export {};
//# sourceMappingURL=updateTag.test.d.ts.map