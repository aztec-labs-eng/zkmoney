#!/usr/bin/env tsx
/**
 * Local ENS Setup Script
 *
 * Deploys ENS infrastructure on a local anvil instance for browser wallet
 * integration testing. Resolver-only — no Aztec sandbox or L2 claim flow needed.
 *
 * Usage:
 *   1. Start anvil: `anvil`
 *   2. Build contracts: `cd packages/l1-bridge && forge build`
 *   3. Run: `pnpm local:ens`
 *
 * Environment variables (all optional):
 *   L1_RPC_URL          — anvil RPC URL (default: http://localhost:8545)
 *   GATEWAY_PORT        — gateway server port (default: 5030)
 */
export {};
//# sourceMappingURL=setup-local-ens.d.ts.map