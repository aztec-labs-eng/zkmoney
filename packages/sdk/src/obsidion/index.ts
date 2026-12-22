export { ObsidionAccount } from "./alpha/account/ObsidionAccount.js"
export { ObsidionAccountContractManager } from "./alpha/account/ObsidionAccountContractManager.js"
export { ObsidionAccountEntrypoint } from "./alpha/account/ObsidionAccountEntrypoint.js"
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
export * from "./ObsidionWallet.js"
export * from "./ObsidionAlphaTestWallet.js"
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
export type { OriginalFlowKind, TxKind } from "@obsidion/core/types"
export {
  CLOCK_SKEW_MARGIN_MS,
  InMemoryPendingTxStore,
  MAX_TX_LIFETIME_MS,
  type IPendingTxStore,
  type PendingTxListListener,
  type PendingTxRecord,
  type PendingTxStoreListener,
} from "./pending/index.js"
