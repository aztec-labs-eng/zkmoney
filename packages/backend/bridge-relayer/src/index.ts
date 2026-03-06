/**
 * Bridge Relayer Service
 *
 * Handles the full L1→L2 bridging flow:
 * - L1: Setup deposit EOA (EIP-7702), sweep tokens to portal
 * - L2: Wait for message sync, claim tokens to user
 */

export { BridgeService, type BridgeServiceConfig } from "./BridgeService.js"
export {
  createRelayerBackend,
  type RelayerBackendConfig,
  type RelayerBackendResult,
} from "./createRelayerBackend.js"
export { L2Claimer, type L2ClaimerConfig, type ClaimParams, type StealthClaimParams, type PaylinkParams } from "./L2Claimer.js"
export { L2Refunder, type L2RefunderConfig, type RefundResult } from "./L2Refunder.js"
export { RefundScheduler, type RefundSchedulerConfig } from "./RefundScheduler.js"
export { relayerState, type PaylinkRecord } from "./RelayerState.js"
export * from "./types.js"

// Re-export L1 types from l1-bridge for convenience
export type { BridgeManagerConfig, SetupResult, SweepResult } from "@obsidion/l1-bridge"
