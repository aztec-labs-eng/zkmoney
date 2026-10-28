/**
 * Paylink processor module
 * Provides type-specific processors for handling different paylink commitments
 */

export { PaylinkProcessorFactory } from "./create/PaylinkProcessorFactory.js"
export { BasePaylinkProcessor } from "./create/processors/BasePaylinkProcessor.js"
export type {
  DepositArg,
  PaylinkConstructorArgs,
} from "./create/processors/BasePaylinkProcessor.js"
export { DirectPaylinkProcessor } from "./create/processors/DirectPaylinkProcessor.js"
export { EmailPaylinkProcessor } from "./create/processors/EmailPaylinkProcessor.js"
export {
  SplitPaylinkProcessor,
  padSplitMembers,
  splitModeFromCode,
  SPLIT_MODE_CODES,
} from "./create/processors/SplitPaylinkProcessor.js"
export {
  assertLinkChain,
  assertLinkClass,
  encodePaylinkInline,
  decodePaylinkInline,
  MAX_ROSTER_FRAGMENT_BYTES,
  MAX_PAYLINK_NAME_BYTES,
  LINK_CLASS_REFUSAL,
} from "./link/paylinkInlineCodec.js"
export {
  buildPotSignatures,
  computePotJoinMessage,
  computePotMemoHash,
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
  POT_TX_AMOUNT_CAP,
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
} from "./pot/potSigning.js"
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
} from "./pot/potArrivals.js"
export { resolveShortPaylink } from "./link/shortPaylink.js"
export { buildOperationCall } from "./claim/paylinkClaimSubmit.js"
export { paylinkL1Caller } from "./claim/paylinkL1Claim.js"
export type { PaylinkL1Payout, PaylinkL1Proof } from "./claim/paylinkL1Claim.js"
export {
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
  readPaylinkEscrowNote,
  type PaylinkExitArgs,
  type PaylinkVoucherDeps,
} from "./claim/paylinkVoucher.js"
export {
  makePaylinkDepositSpendMetadataResolver,
  makePaylinkSpendMetadataResolver,
} from "./claim/paylinkSpendMetadata.js"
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
} from "./pot/potBatch.js"

export { discoverFrozenEscrows, paylinkRefundOwner } from "./escrow/frozenEscrows.js"
export {
  assertPaylinkTerms,
  buildPaylinkNoteView,
  packPaylinkData,
  PAYLINK_TERMS_REFUSAL,
  paylinkTerms,
  unpackPaylinkData,
  type PaylinkClaimWindowStatus,
  type PaylinkNoteData,
  type PaylinkNoteView,
  type RawPaylinkNote,
} from "./escrow/paylinkNoteData.js"
export {
  buildPaylinkCompleteAddress,
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  derivePaylinkFallbackSecretKey,
  MAX_PAYLINK_NONCES_PER_DAY,
  reconstructPaylinkPublicKeys,
  registerPaylinkContractWithKeys,
  type PaylinkDerivedKeyMaterial,
  type PaylinkKeyMaterial,
} from "./escrow/paylinkKeys.js"
export {
  findDepositTxHash,
  findEscrowDepositTx,
  PAYLINK_NONCE_EPOCH_DAY,
  scanPaylinkEscrows,
  type PaylinkScanNode,
  type RecoveredPaylinkEscrow,
} from "./escrow/paylinkRecovery.js"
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
