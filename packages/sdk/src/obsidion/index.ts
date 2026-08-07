// Alpha account (default exports)
export { ObsidionAccount } from "./alpha/account/ObsidionAccount.js"
export { ObsidionAccountContractManager } from "./alpha/account/ObsidionAccountContractManager.js"
export { ObsidionAccountEntrypoint } from "./alpha/account/ObsidionAccountEntrypoint.js"
export {
  buildRecoveryTxRequest,
  buildRecoveryTxRequestFromSecrets,
} from "./alpha/account/recovery.js"
export * from "./alpha/auth/index.js"
export * from "./ObsidionWallet.js"
export * from "./ObsidionAlphaTestWallet.js"
// Staged execution: the generic finalize-against-simulation primitive
// consumed by `ObsidionWallet.sendTx` and produced by `buildTeeOperation`
export {
  InvalidEffectDeltasError,
  ProvenGasExceedsLimitsError,
  assertProvenGasWithinLimits,
  priceDeclaredEffectDeltas,
  type DeclaredEffectDeltas,
  type FinalizedPayload,
  type PayloadFinalizer,
} from "./stagedExecution.js"
// Typed error raised by `getDefaultSendOptions` / `ClientFeeService` when
// sponsor-zk fee payment cannot be served. Mobile dispatches on `reason`.
export { FeeUnavailableError, type FeeUnavailableReason } from "./FeeUnavailableError.js"
// Public proving-progress helper (PerfBucketAccumulator stays internal).
export {
  proveTxWithProgress,
  readTimingBenchFlag,
  setTimingBenchFlag,
} from "./proving-progress-helpers.js"

// Time-performance benchmark (docs/plans/2026-06-03-001). The registry sink API
// is consumed by the front-core driver + accumulator; flag-gated and inert
// unless EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH is set.
export {
  benchmarkRegistry,
  type BenchmarkSampleSink,
  type TeeLegContribution,
  type ProveLegContribution,
} from "./benchmark/benchmarkRegistry.js"
export { extractProveTimings, type ProveTimingScalars } from "./benchmark/proveTimingExtract.js"
export {
  extractSimFunctions,
  normalizeFunctionName,
  NON_ALLOWLISTED,
} from "./benchmark/simFunctionExtract.js"
// Cancel + Speed Up race types — re-exported from proving-progress
// where the emit boundary owns them. See packages/proving-progress/src/race.ts.
export type {
  OriginalFlowKind,
  ReplacementLegKind,
  TxKind,
  TxRaceTerminalState,
  TxRaceErrorReason,
  TxRaceTransitionalSignal,
  TerminalStateEvent,
} from "@obsidion/proving-progress"
// Pending-tx store interface + in-memory default.
export {
  CLOCK_SKEW_MARGIN_MS,
  InMemoryPendingTxStore,
  MAX_TX_LIFETIME_MS,
  type EncodedExecutionPayload,
  type EncodedFeeOptions,
  type IPendingTxStore,
  type PendingTxListListener,
  type PendingTxRecord,
  type PendingTxStoreListener,
} from "./pending/index.js"
// MasterKeyProvider DI surface — needed by mobile boot to wire a
// MobileAlphaAuthService-backed provider into the wallet.
export { type MasterKeyProvider } from "./cancel/buildCancelTxRequest.js"
// Cancel pre-dispatch AbortError helpers. The MARKED variant is thrown
// inside `PaylinkService.claimPaylink` / `refundPaylink` when the caller's
// `options.isCancelled()` returns true after `consumeNote` and before leaf
// dispatch; the type guard lets front-core hooks discriminate hook-owned
// terminalize from orchestrator-owned terminalize.
export {
  makeAbortError,
  makePaylinkPreDispatchAbortError,
  isPaylinkPreDispatchAbortError,
} from "./cancel/abort.js"
// ObsidionWalletTest is NOT barrel-exported: it imports @aztec/pxe/server (Node.js-only)
// which pulls lmdb/native binaries into the mobile bundle. Import it directly where needed:
//   import { ObsidionWalletTest } from "@obsidion/sdk/obsidion/ObsidionWalletTest.js"

// ObsidionWalletBackend is NOT barrel-exported for the same reason (imports @aztec/pxe/server).
// Backend services should import directly:
//   import { ObsidionWalletBackend } from "@obsidion/sdk/obsidion/ObsidionWalletBackend.js"
