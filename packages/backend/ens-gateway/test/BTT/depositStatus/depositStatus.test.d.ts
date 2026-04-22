/**
 * BTT — createDepositStatusRouter GET /:depositAddress
 *
 * Branch Tree Test covering every path through the deposit-status route handler:
 *   - Invalid depositAddress (Zod params validation)
 *   - Store lookup (not found)
 *   - Record status: failed, no sweepJobId (detecting)
 *   - Relayer proxy: 404, non-ok, network error, ok with phase translation
 *   - Unexpected error
 *
 * IStealthAddressStore is injected directly. Global fetch is mocked for relayer calls.
 */
export {};
//# sourceMappingURL=depositStatus.test.d.ts.map