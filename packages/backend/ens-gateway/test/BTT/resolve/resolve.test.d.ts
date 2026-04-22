/**
 * BTT — createResolveRouter GET /:sender/:data
 *
 * Branch Tree Test covering every path through the CCIP-Read resolve route:
 *   - Invalid params (Zod: sender format, data hex)
 *   - Malformed callData (ABI decode failure)
 *   - User not found / missing stealth keys → 404
 *   - Full success path: stealth generation + signing + ABI response
 *   - Unexpected error → 500
 *
 * viem's createPublicClient is mocked to control l1Client.getBlock().
 */
export {};
//# sourceMappingURL=resolve.test.d.ts.map