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
  assertLinkChain,
  assertLinkClass,
  encodePaylinkInline,
  decodePaylinkInline,
} from "./paylinkInlineCodec.js"
export {
  MAX_ROLES,
  MAX_VKEYS_PER_ROLE,
  ROLE_IDENTITY,
  ROLE_INVOICE,
  ROLE_INVOICE_B64,
  ROLE_INVOICE_FINAL,
  ROLE_INVOICE_INFLATE,
  ROLE_INVOICE_OBJECTS,
  ROLE_INVOICE_PAGE,
  ROLE_INVOICE_PAGE_NODE,
  ROLE_PAYOUT,
  TIER_BEARER,
  TIER_EMAIL,
  TIER_INVOICE,
  tierVkeyArgs,
  type TierRoleKeys,
} from "./proofTiers.js"
export { buildOperationCall } from "./paylinkClaimSubmit.js"
export type { PaylinkL1Proof } from "./paylinkL1Claim.js"
export {
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
  readPaylinkEscrowNote,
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
  derivePaylinkFallbackSecretKey,
  MAX_PAYLINK_NONCES_PER_DAY,
  reconstructPaylinkPublicKeys,
  registerPaylinkContractWithKeys,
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
export * from "./invoiceDeposit.js"
export * from "./invoiceEscrow.js"
export * from "./invoiceTermsNames.js"
export * from "./invoiceHandoffLink.js"
export * from "./invoiceHandoffCheck.js"
export * from "./invoiceSwap.js"
