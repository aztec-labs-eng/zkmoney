/**
 * Unit tests for L1Withdrawer (src/L1Withdrawer.ts).
 *
 * External edges are mocked at the module boundary:
 *   - @aztec/ethereum/client   → createExtendedL1Client
 *   - @aztec/stdlib/messaging  → computeL2ToL1MembershipWitness, getL2ToL1MessageLeafId
 *   - @aztec/aztec.js/ethereum → L1TokenPortalManager
 *   - viem                     → getContract (pass-through for the rest)
 *   - @obsidion/sdk            → sendEmptyTxs (Network preserved)
 *
 * waitForProvenBlock polls every 5s in production mode, so those tests use
 * fake timers + vi.advanceTimersByTimeAsync. Rejection assertions are
 * attached BEFORE advancing time so the catch handler is in place when the
 * promise settles (otherwise Vitest flags unhandled rejections).
 */
export {};
//# sourceMappingURL=L1Withdrawer.test.d.ts.map