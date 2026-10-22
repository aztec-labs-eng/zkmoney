/**
 * Paylink processor module
 * Provides type-specific processors for handling different paylink commitments
 */

export { PaylinkProcessorFactory } from "./PaylinkProcessorFactory.js"
export { BasePaylinkProcessor } from "./processors/BasePaylinkProcessor.js"
export type { DepositArg, PaylinkConstructorArgs } from "./processors/BasePaylinkProcessor.js"
export { DirectPaylinkProcessor } from "./processors/DirectPaylinkProcessor.js"
export { EmailPaylinkProcessor } from "./processors/EmailPaylinkProcessor.js"
export {
  SplitPaylinkProcessor,
  padSplitMembers,
  splitModeFromCode,
  SPLIT_MODE_CODES,
} from "./processors/SplitPaylinkProcessor.js"
export {
  assertLinkChain,
  assertLinkClass,
  encodePaylinkInline,
  decodePaylinkInline,
  MAX_ROSTER_FRAGMENT_BYTES,
  MAX_PAYLINK_NAME_BYTES,
} from "./paylinkInlineCodec.js"
export {
  buildPotSignatures,
  computePotJoinMessage,
  computePotMemoHash,
  computePotMetaHash,
  computePotProposalHash,
  computePotProposalHashFields,
  newPotProposal,
  padPotProposal,
  POT_ACTION_CODES,
  POT_LEGS,
  POT_MEMO_MAX_BYTES,
  POT_MAX_CREDITS,
  POT_PROPOSAL_TTL_SECONDS,
  potProposalFromWire,
  potProposalNullifier,
  potProposalProblem,
  potProposalToWire,
  potTerminalNullifier,
  signPotJoin,
  verifyPotJoin,
  computePotKeyBindingMessage,
  signPotKeyBinding,
  verifyPotKeyBinding,
  type PotKeyBindingInput,
  type PotAction,
  type PotJoinInput,
  type PotLeg,
  type PotProposal,
  type PotOutLeg,
  computePayoutTicketMessage,
  computePotOutFields,
  POT_SHARE_CAP,
  signPayoutTicket,
  verifyPayoutTicket,
  type PayoutTicketInput,
  computeSplitImmutablesHash,
  computeSplitMembersHash,
  packSplitConfigData,
  canonicalGroupExpenseHash,
  canonicalGroupExpenseVoidHash,
  canonicalGroupSettlementHash,
  canonicalGroupSettlementRoundHash,
  computePotApprovalMessage,
  decodePotPubkey,
  decodePotSignature,
  derivePotSigningKey,
  derivePotSigningPubkey,
  encodePotPubkey,
  encodePotSignature,
  padSplitSignerPubkeys,
  potMemberStealthSecret,
  signGroupExpense,
  signGroupExpenseVoid,
  signGroupSettlement,
  signGroupSettlementRound,
  signPotProposal,
  verifyGroupExpense,
  verifyGroupExpenseVoid,
  verifyGroupSettlement,
  verifyGroupSettlementRound,
  verifyPotSignature,
  type GroupExpenseSigningInput,
  type GroupExpenseVoidSigningInput,
  type GroupSettlementRoundSigningInput,
  type GroupSettlementSigningInput,
  type PotMemberSignature,
} from "./potSigning.js"
export {
  POT_CREDIT_BATCH,
  POT_ESCROW_TIP_LADDER,
  capSplitShares,
  padPotCredits,
  payoutTicketFromWire,
  payoutTicketProblem,
  payoutTicketToWire,
  planPotCreditBatches,
  potArrivalCommitment,
  potArrivalMessageHash,
  potArrivalNullifier,
  potArrivalSalt,
  potEscrowNonce,
  potEscrowTipRung,
  potOutEscrow,
  potOutLeg,
  potOutRecoverySalt,
  potOutSalt,
  skyEscrowArgsFromWire,
  skyEscrowRun,
  skyEscrowArgsToWire,
  type PayoutTicket,
  type PotArrival,
  type PotOutDestination,
} from "./potArrivals.js"
export { deriveDonationRelay, donationRelaySecret } from "./donationRelay.js"
export { buildOperationCall } from "./paylinkClaimSubmit.js"
export { paylinkL1Caller } from "./paylinkL1Claim.js"
export type { PaylinkL1Payout, PaylinkL1Proof } from "./paylinkL1Claim.js"
export {
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
  readPaylinkEscrowNote,
  type PaylinkExitArgs,
  type PaylinkVoucherDeps,
} from "./paylinkVoucher.js"
export {
  makePaylinkDepositSpendMetadataResolver,
  makePaylinkSpendMetadataResolver,
} from "./paylinkSpendMetadata.js"
export {
  estimatePotBatch,
  estimatePotCredit,
  estimatePotPush,
  estimatePotPushOut,
  maxInlinePotPushes,
  maxPotCredits,
  maxPotPushes,
  planPotPushBatches,
  potFrameProblem,
  POT_FRAME_LIMITS,
  POT_SLOT_FRAME,
  type PotBatchContext,
  type PotBatchEstimate,
  type PotFrameEffects,
} from "./potBatch.js"
export { discoverFrozenEscrows, paylinkRefundOwner } from "./frozenEscrows.js"
export {
  buildPaylinkNoteView,
  unpackPaylinkData,
  type PaylinkClaimWindowStatus,
  type PaylinkNoteData,
  type PaylinkNoteView,
  type RawPaylinkNote,
} from "./paylinkNoteData.js"
export {
  buildPaylinkCompleteAddress,
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  derivePaylinkFallbackSecretKey,
  MAX_PAYLINK_NONCES_PER_DAY,
  reconstructPaylinkPublicKeys,
  registerPaylinkContractWithKeys,
  withPaylinkKeysHidden,
  type PaylinkDerivedKeyMaterial,
  type PaylinkKeyMaterial,
} from "./paylinkKeys.js"
export {
  findDepositTxHash,
  findEscrowDepositTx,
  PAYLINK_NONCE_EPOCH_DAY,
  scanPaylinkEscrows,
  type PaylinkScanNode,
  type RecoveredPaylinkEscrow,
} from "./paylinkRecovery.js"
export type {
  CommitmentInput,
  DirectClaimInput,
  EmailCommitmentInput,
  ClaimInput,
  BaseClaimInput,
  ZkProofClaimInput,
  isZkProofClaimInput,
  ClaimService,
  ClaimTransactionResult,
} from "./types.js"
export * from "./goldenTicket.js"
export { openPotLedger, type PotLedger } from "./potLedger.js"
