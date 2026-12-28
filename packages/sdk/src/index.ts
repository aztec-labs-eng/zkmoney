// Re-export everything from @obsidion/contracts so existing consumers don't break
export * from "@obsidion/contracts"

// SDK-specific exports
export * from "./oxide/token/publishDaLogs.js"
export * from "./oxide/withdrawal/burnWithdrawals.js"
export * from "./oxide/withdrawal/withdrawalFinalization.js"
export * from "./oxide/portal/portalIdentity.js"
export * from "./oxide/withdrawal/withdrawFinalizationCall.js"
export { readRetiredExecutor, type RetiredExecutor } from "./oxide/withdrawal/retiredExecutor.js"
export * from "./oxide/withdrawal/skyEscrowOutcome.js"
export * from "./oxide/withdrawal/acrossRoutes.js"
export * from "./oxide/withdrawal/donationTotal.js"
export * from "./oxide/withdrawal/multiStepRecovery.js"
export * from "./oxide/withdrawal/recoveryEscrowReader.js"
export * from "./oxide/withdrawal/executorBridgeOut.js"
export * from "./oxide/withdrawal/executorPayout.js"
export * from "./oxide/withdrawal/executorSwap.js"
export * from "./oxide/withdrawal/executorUnwrap.js"
export { STABLECOIN_TOKENS } from "./oxide/withdrawal/stableConversion.js"
export * from "./oxide/withdrawal/stablecoinPayoutQuote.js"
export * from "./oxide/holdings/holdingDeployment.js"
export * from "./oxide/holdings/adapters.js"
export * from "./oxide/holdings/conversion.js"
export * from "./oxide/holdings/conversions/index.js"
export * from "./oxide/holdings/terms.js"
export * from "./oxide/holdings/terms/index.js"
export * from "./oxide/holdings/terms/erc4626.js"
export * from "./oxide/holdings/moveRoute.js"
export * from "./oxide/holdings/vaultSwapRoute.js"
export * from "./oxide/holdings/moveQuote.js"
export * from "./oxide/holdings/vaultSwapQuote.js"
export * from "./oxide/holdings/moveBurns.js"
export * from "./oxide/portal/portalCapacity.js"
export * from "./oxide/portal/portalFreeze.js"
export * from "./oxide/token/tokenRegistration.js"
export * from "./oxide/portal/portalCapError.js"
export * from "./oxide/portal/sipaPortalTerms.js"
export * from "./oxide/portal/deploymentTable.js"
export * from "./oxide/tip/balanceSlot.js"
export * from "./oxide/tip/proverTipQuote.js"
export * from "./oxide/tip/tipQuote.js"
export {
  simulateBackupSweep,
  RevertingSweepError,
  type RelayerTipEstimate,
} from "./oxide/tip/l1OperationQuote.js"
export { Fr } from "@aztec-labs/aztec.js/fields"
export {
  encodeAddPasskeyIntentData,
  encodeAddPasskeyProofs,
} from "@obsidion/l1-contracts/add_passkey_intent.js"
export { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
export * from "./email/index.js"
export * from "./feePaymentMethod/index.js"
export * from "./obsidion/index.js"
export * from "./services/index.js"
export * from "./utils/index.js"
export * from "./xmtp/index.js"
export * from "./node/createNode.js"

// RegistrationIntent + K1PointArg surface from both @obsidion/contracts (core's
// registration-by-deposit mirror) and services/sipaIntents (oxide's intent type). Both carry the
// identity record plus the routing; oxide's is canonical, so re-export it explicitly to resolve
// the star-export ambiguity.
export type { RegistrationIntent, K1PointArg } from "./services/sipa/sipaIntents.js"
