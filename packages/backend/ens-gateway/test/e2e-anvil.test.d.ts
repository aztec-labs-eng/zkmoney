/**
 * ENS Gateway E2E Tests — with real Anvil deployment
 *
 * Deploys MockERC20, MockPortal, and StealthDepositFactory to a local Anvil
 * instance, then exercises the full gateway flow end-to-end:
 *
 *   register → resolve (get stealth address) → fund deposit address →
 *   SweepPoller detects balance → factory.deploy() sweeps to portal
 *
 * Verifies:
 * - Gateway-computed CREATE2 address matches on-chain factory.computeAddress()
 * - Tokens sent to the stealth address can be swept via factory.deploy()
 * - Constructor auto-sweeps tokens to the portal
 * - Portal receives correct recipientHash and amount
 */
export {};
//# sourceMappingURL=e2e-anvil.test.d.ts.map