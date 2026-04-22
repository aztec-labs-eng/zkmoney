/**
 * Bridge Relayer Service
 *
 * Handles the full L1→L2 bridging flow:
 * - L1: Setup deposit EOA (EIP-7702), sweep tokens to portal
 * - L2: Wait for message sync, claim tokens to user
 */
export { BridgeService } from "./BridgeService.js";
export { createRelayerBackend, } from "./createRelayerBackend.js";
export { L2Claimer } from "./L2Claimer.js";
// In-memory store — kept for unit tests that do not need a running Postgres instance.
export { RelayerState } from "./RelayerState.js";
// Postgres-backed store — use this in production.
export { PgRelayerStore } from "./db/PgRelayerStore.js";
// Database infrastructure — pool factory and migration runner.
export { createPool } from "./db/pool.js";
export { migrate } from "./db/migrate.js";
export * from "./types.js";
//# sourceMappingURL=index.js.map