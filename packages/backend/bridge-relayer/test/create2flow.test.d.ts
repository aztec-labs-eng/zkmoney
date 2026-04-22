/**
 * E2E Test: CREATE2 Stealth ENS Flow
 *
 * Exercises the full ENS stealth deposit flow end-to-end:
 *
 *   Alice registers `alice.zk.money` → Bob resolves it via CCIP-Read →
 *   gets stealth CREATE2 deposit address → funds it → relayer sweeps +
 *   claims on L2 → Alice's L2 account receives the tokens.
 *
 * Prerequisites:
 *   aztec start --local-network
 */
export {};
//# sourceMappingURL=create2flow.test.d.ts.map