#!/usr/bin/env tsx
/**
 * Fork-Based ENS Setup Script
 *
 * Forks mainnet via anvil so the real ENS registry (chain ID 1) is available.
 * Impersonates the zk.money name owner and points the resolver at our
 * ObsidionStealthResolver. MetaMask will resolve ENS names natively since
 * the chain ID is 1.
 *
 * Usage:
 *   1. Start anvil forking mainnet:
 *        anvil --fork-url https://eth-mainnet.g.alchemy.com/v2/YOUR_KEY --chain-id 1
 *   2. Build contracts: `cd packages/l1-bridge && forge build`
 *   3. Run: `pnpm local:ens:fork`
 *
 * Environment variables (all optional):
 *   L1_RPC_URL          — anvil RPC URL (default: http://localhost:8545)
 *   GATEWAY_PORT        — gateway server port (default: 5030)
 */
export {};
//# sourceMappingURL=setup-fork-ens.d.ts.map