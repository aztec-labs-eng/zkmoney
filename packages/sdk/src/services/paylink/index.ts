/**
 * Paylink processor module
 * Provides type-specific processors for handling different paylink commitments
 */

export { PaylinkProcessorFactory } from "./PaylinkProcessorFactory.js"
export { BasePaylinkProcessor } from "./processors/BasePaylinkProcessor.js"
export type { PaylinkConstructorArgs } from "./processors/BasePaylinkProcessor.js"
export { DirectPaylinkProcessor } from "./processors/DirectPaylinkProcessor.js"
export { EmailPaylinkProcessor } from "./processors/EmailPaylinkProcessor.js"
export {
  SplitPaylinkProcessor,
  padSplitMembers,
  computeSplitProposalHash,
  splitModeFromCode,
  SPLIT_MODE_CODES,
} from "./processors/SplitPaylinkProcessor.js"
export {
  encodePaylinkInline,
  decodePaylinkInline,
  MAX_FRAGMENT_BYTES,
  MAX_PAYLINK_NAME_BYTES,
} from "./paylinkInlineCodec.js"
export {
  buildDistributeSignatures,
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
export { buildOperationCall } from "./paylinkClaimSubmit.js"
export {
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
  type PaylinkExitArgs,
  type PaylinkVoucherDeps,
} from "./paylinkVoucher.js"
export { makePaylinkSpendMetadataResolver } from "./paylinkSpendMetadata.js"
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
  derivePaylinkTaggingPublicKey,
  derivePaylinkTaggingSecretKey,
  MAX_PAYLINK_NONCES_PER_DAY,
  reconstructPaylinkPublicKeys,
  registerPaylinkContractWithKeys,
  type PaylinkDerivedKeyMaterial,
  type PaylinkKeyMaterial,
} from "./paylinkKeys.js"
export {
  findDepositTxHash,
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
  EmailClaimInput,
  GoogleEmailClaimInput,
  AppleEmailClaimInput,
  BaseClaimInput,
  ZkProofClaimInput,
  isZkProofClaimInput,
  PaylinkClaimParams,
  ClaimService,
  ClaimTransactionResult,
} from "./types.js"
