/**
 * Paylink processor module
 * Provides type-specific processors for handling different paylink commitments
 */

export { PaylinkProcessorFactory } from "./PaylinkProcessorFactory.js"
export { BasePaylinkProcessor } from "./processors/BasePaylinkProcessor.js"
export type { PaylinkConstructorArgs } from "./processors/BasePaylinkProcessor.js"
export { DirectPaylinkProcessor } from "./processors/DirectPaylinkProcessor.js"
export { EmailPaylinkProcessor } from "./processors/EmailPaylinkProcessor.js"
export { NamePaylinkProcessor } from "./processors/NamePaylinkProcessor.js"
export { TwitterPaylinkProcessor } from "./processors/TwitterPaylinkProcessor.js"
export { encodePaylinkInline, decodePaylinkInline } from "./paylinkInlineCodec.js"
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
  derivePaylinkKeys,
  derivePaylinkTaggingPublicKey,
  derivePaylinkTaggingSecretKey,
  reconstructPaylinkPublicKeys,
  registerPaylinkContractWithKeys,
  type PaylinkDerivedKeyMaterial,
  type PaylinkKeyMaterial,
} from "./paylinkKeys.js"
export type {
  CommitmentInput,
  DirectClaimInput,
  EmailCommitmentInput,
  NameCommitmentInput,
  TwitterCommitmentInput,
  ClaimInput,
  EmailClaimInput,
  GoogleEmailClaimInput,
  AppleEmailClaimInput,
  NameClaimInput,
  TwitterClaimInput,
  BaseClaimInput,
  ZkProofClaimInput,
  isZkProofClaimInput,
  PaylinkClaimParams,
  ClaimService,
  ClaimTransactionResult,
} from "./types.js"
