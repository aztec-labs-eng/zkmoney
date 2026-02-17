import { Fr } from "@aztec/aztec.js/fields"
import { FieldLike } from "@aztec/aztec.js/abi"
import { Account } from "@aztec/aztec.js/account"

/**
 * Email paylink commitment input - just the email
 */
export interface EmailCommitmentInput {
  email: string
}

/**
 * Name paylink commitment input - just first and last name
 */
export interface NameCommitmentInput {
  firstName: string
  lastName: string
}

/**
 * Twitter paylink commitment input - just the username
 */
export interface TwitterCommitmentInput {
  username: string
}

/**
 * Union type for commitment inputs
 */
export type CommitmentInput =
  | string
  | EmailCommitmentInput
  | NameCommitmentInput
  | TwitterCommitmentInput

/**
 * Common paylink claim parameters (shared across all types)
 */
export interface PaylinkClaimParams {
  secret: string
  initHash: string
  tokenAddress: string
  recipient: Account
}

/**
 * Base claim input type
 */
export interface BaseClaimInput {
  // Processor-specific data will be added by each implementation
  [key: string]: unknown
}

/**
 * Email claim input (JWT proof)
 */
export interface EmailClaimInput extends BaseClaimInput {
  jwtProof: {
    header: string
    payload: string
    signature: string
  }
}

/**
 * Name claim input (zkPassport proof)
 */
export interface NameClaimInput extends BaseClaimInput {
  proof: {
    committed_inputs: unknown[]
    [key: string]: unknown
  }
}

/**
 * Twitter claim input (zkTLS attestation)
 */
export interface TwitterClaimInput extends BaseClaimInput {
  publicKeyX: FieldLike
  publicKeyY: FieldLike
  hash: FieldLike
  signature: FieldLike
  requestUrl: FieldLike[]
  allowedUrl: FieldLike[]
  dataHash: FieldLike
  plainJsonResponse: FieldLike[]
  id: FieldLike
}

/**
 * Union type for all claim inputs
 */
export type ClaimInput = EmailClaimInput | NameClaimInput | TwitterClaimInput
