/**
 * Bridge Relayer Service
 *
 * Handles the full L1→L2 bridging flow:
 * - L1: Setup deposit EOA (EIP-7702), sweep tokens to portal
 * - L2: Wait for message sync, claim tokens to user
 */
export { BridgeService, type BridgeServiceConfig } from "./BridgeService.js";
export { createRelayerBackend, type RelayerBackendConfig, type RelayerBackendResult, } from "./createRelayerBackend.js";
export { L2Claimer, type L2ClaimerConfig, type ClaimParams } from "./L2Claimer.js";
export { RelayerState } from "./RelayerState.js";
export { PgRelayerStore } from "./db/PgRelayerStore.js";
export type { IRelayerStore } from "./db/IRelayerStore.js";
export { createPool } from "./db/pool.js";
export { migrate } from "./db/migrate.js";
export * from "./types.js";
//# sourceMappingURL=index.d.ts.map