import { Fr } from "@aztec/aztec.js/fields"
import { FieldLike } from "@aztec/aztec.js/abi"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { ParsedHashingData } from "../../twitter/att_verifier_parsing/src/types.js"
import { AttestationFile } from "../../twitter/att_verifier_parsing/src/index.js"
import { ProofResult } from "@zkpassport/utils/dist/esm/index.js"
import type { MethodOptions } from "../ServiceBase.js"

/**
 * Shared interface for all paylink claim services (email, zkPassport, twitter).
 * Enables PaylinkService to route claims without `as any` casts.
 */
export interface ClaimService {
  claimPayment(
    contractInstance: ContractBase,
    proof: unknown,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<ClaimTransactionResult>
  contractAddress?: AztecAddress
}

export type ClaimTransactionResult = {
  txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
  txHash: Promise<string>
}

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

export type PayLinkAsset = {
  name: string
  symbol: string
  address: string
  decimals: number
  balance?: number
  publicBalance?: number
  privateBalance?: number
  price?: number
  change?: number
  changeAmount?: number
  logo?: string
}

/**
 * Base claim input type
 */
export interface BaseClaimInput {
  // Processor-specific data will be added by each implementation
  [key: string]: unknown
}

/**
 * Google email claim input — JWT from Google Sign-In.
 */
export interface GoogleEmailClaimInput {
  jwt: string
  provider: "google"
  /** Random preimage r such that poseidon2(r, address) equals the JWT nonce claim. */
  nonce_preimage: bigint
}

/**
 * Apple email claim input — JWT from Apple Sign-In plus authorization code
 * (required for c_hash verification).
 */
export interface AppleEmailClaimInput {
  jwt: string
  provider: "apple"
  authorizationCode: string
  /** Random preimage r such that poseidon2(r, address) equals the JWT nonce claim. */
  nonce_preimage: bigint
}

/**
 * Email claim input — supports Google and Apple Sign-In.
 * Plain string is kept for backwards compat (treated as Google).
 * Parsing via prepareJwtFromProvider and encoding into
 * EncodedJwtInput both happen inside EmailPaylinkProcessor.
 */
export type EmailClaimInput = string | GoogleEmailClaimInput | AppleEmailClaimInput

/**
 * Raw zkPassport proof bundle as returned by bundleNameProofFromFixture.
 * Parsing into OuterCircuitInputs happens inside NamePaylinkProcessor.
 */
export interface NameClaimInput extends BaseClaimInput {
  proof_a: ProofResult
  proof_b: ProofResult
  proof_c: ProofResult
  proof_d: ProofResult
}

/**
 * Twitter claim input — raw AttestationFile direct from the zkTLS provider.
 * Parsing into ParsedHashingData happens inside TwitterPaylinkProcessor.
 */
export type TwitterClaimInput = AttestationFile

/**
 * Direct paylink claim input — no proof needed.
 */
export interface DirectClaimInput extends BaseClaimInput {}

/**
 * Email paylink (ZK-JWT) — nested proof bundle verified in-contract via `verify_jwt`.
 */
export interface ZkProofClaimInput {
  zkProof: {
    vkey: FieldLike[]
    proof: FieldLike[]
    public_inputs: string[]
  }
}

export function isZkProofClaimInput(proof: ClaimInput): proof is ZkProofClaimInput {
  if (typeof proof !== "object" || proof === null || !("zkProof" in proof)) return false
  const zk = (proof as ZkProofClaimInput).zkProof
  return zk != null && typeof zk === "object"
}

/**
 * Union type for all claim inputs
 */
export type ClaimInput =
  | EmailClaimInput
  | NameClaimInput
  | TwitterClaimInput
  | DirectClaimInput
  | ZkProofClaimInput
