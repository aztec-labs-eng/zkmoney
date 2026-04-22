/**
 * BTT — createDepositAddressRouter GET /:tag
 *
 * Branch Tree Test covering every path through the deposit-address route handler:
 *   - Invalid tag (Zod params validation: too short, too long, bad chars, injection)
 *   - Valid tag boundary cases (min, max, hyphens)
 *   - User lookup (not found, throws, missing stealth keys, partial keys)
 *   - Stealth address generation (succeeds, throws)
 *
 * All dependencies are mocked — no DB or external services required.
 */
export {};
//# sourceMappingURL=depositAddress.test.d.ts.map