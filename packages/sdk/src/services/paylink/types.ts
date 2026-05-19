// Pure-data paylink types whose import chains stay clean now live in
// @obsidion/core/types. Proof-bearing types that depend on twitter
// att_verifier_parsing or @zkpassport/utils stay here in SDK.
//
// Re-export the moved set so existing imports from this path keep working.
export {
  type EmailCommitmentInput,
  type NameCommitmentInput,
  type TwitterCommitmentInput,
  type CommitmentInput,
  type PayLinkAsset,
  type BaseClaimInput,
  type GoogleEmailClaimInput,
  type AppleEmailClaimInput,
  type EmailClaimInput,
  type DirectClaimInput,
  type ZkProofClaimInput,
} from "@obsidion/core/types"

import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { AttestationFile } from "../../twitter/att_verifier_parsing/src/index.js"
import { ProofResult } from "@zkpassport/utils/dist/esm/index.js"
import type { MethodOptions } from "../ServiceBase.js"
import type { TokenService } from "../TokenService.js"
import type {
  BaseClaimInput,
  EmailClaimInput,
  DirectClaimInput,
  ZkProofClaimInput,
} from "@obsidion/core/types"

/**
 * Extra context every claim service needs to drive oxide's `submit()`
 * outer-call pipeline:
 *   - `tokenService` exposes the AssertedTokenContract + TEE signer used as
 *     the inner spending-method target.
 *   - `paylinkSecret` / `paylinkInstance` / `depositTxHash` derive the
 *     `SpendMetadataResolver` for the paylink-contract-owned note that the
 *     internal `transfer(paylink -> claimer, amount)` nullifies.
 */
export interface ClaimSubmitContext {
  tokenService: TokenService
  paylinkSecret: Fr
  paylinkInstance: ContractInstanceWithAddress
  depositTxHash: TxHash
}

/**
 * Shared interface for all paylink claim services (email, zkPassport, twitter).
 * Enables PaylinkService to route claims without `as any` casts.
 */
export interface ClaimService {
  claimPayment(
    contractInstance: ContractBase,
    proof: unknown,
    recipient: Account,
    submitContext: ClaimSubmitContext,
    options?: MethodOptions,
  ): Promise<ClaimTransactionResult>
  contractAddress?: AztecAddress
}

export type ClaimTransactionResult = {
  txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
  txHash: Promise<string>
}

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
 * Union type for all claim inputs
 */
export type ClaimInput =
  | EmailClaimInput
  | NameClaimInput
  | TwitterClaimInput
  | DirectClaimInput
  | ZkProofClaimInput

export function isZkProofClaimInput(proof: ClaimInput): proof is ZkProofClaimInput {
  if (typeof proof !== "object" || proof === null || !("zkProof" in proof)) return false
  const zk = (proof as ZkProofClaimInput).zkProof
  return zk != null && typeof zk === "object"
}
