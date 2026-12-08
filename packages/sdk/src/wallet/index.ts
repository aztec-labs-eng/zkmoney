// Alpha account (default exports)
export { ZkMoneyAccount } from "./alpha/account/ZkMoneyAccount.js"
export { ZkMoneyAccountContractManager } from "./alpha/account/ZkMoneyAccountContractManager.js"
export { ZkMoneyAccountEntrypoint } from "./alpha/account/ZkMoneyAccountEntrypoint.js"
export { deriveAccountSecretKey } from "./alpha/account/accountSecretKey.js"
export {
  MAX_ACCOUNT_PASSKEYS,
  alphaPasskeySet,
  normalizePubkeyHex,
  passkeySetHas,
  pubkeyHexOf,
  type AlphaPasskeySet,
} from "./alpha/account/alphaPasskeySet.js"
export * from "./alpha/auth/index.js"
export * from "./ZkMoneyWallet.js"
export * from "./ZkMoneyAlphaTestWallet.js"
// Staged execution: the generic finalize-against-simulation primitive
// consumed by `ZkMoneyWallet.sendTx` and produced by `buildTeeOperation`
export {
  InvalidEffectDeltasError,
  ProvenGasExceedsLimitsError,
  assertProvenGasWithinLimits,
  priceDeclaredEffectDeltas,
  type DeclaredEffectDeltas,
  type FinalizedPayload,
  type PayloadFinalizer,
} from "./stagedExecution.js"
export { FeeUnavailableError } from "./FeeUnavailableError.js"
export { TxRejectedError } from "./TxRejectedError.js"
export { serialTurns, type SendProgress, type SendTurns } from "./sendTurns.js"
export {
  proveTxWithProgress,
  readTimingBenchFlag,
  setPerfLogFlag,
  setTimingBenchFlag,
} from "./proving-progress-helpers.js"

// Time-performance benchmark. Flag-gated (`readTimingBenchFlag`) and inert unless enabled.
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
export type { OriginalFlowKind, TxKind } from "@zkmoney/core/types"
// Pending-tx store interface + in-memory default.
export {
  CLOCK_SKEW_MARGIN_MS,
  InMemoryPendingTxStore,
  MAX_TX_LIFETIME_MS,
  type IPendingTxStore,
  type PendingTxListListener,
  type PendingTxRecord,
  type PendingTxStoreListener,
} from "./pending/index.js"
// ZkMoneyWalletTest is NOT barrel-exported: it imports @aztec-labs/pxe/server (Node.js-only)
// which pulls lmdb/native binaries into browser bundles. Import it directly where needed:
//   import { ZkMoneyWalletTest } from "@zkmoney/sdk/obsidion/ZkMoneyWalletTest.js"

// ZkMoneyWalletBackend is NOT barrel-exported for the same reason (imports @aztec-labs/pxe/server).
// Backend services should import directly:
//   import { ZkMoneyWalletBackend } from "@zkmoney/sdk/obsidion/ZkMoneyWalletBackend.js"
