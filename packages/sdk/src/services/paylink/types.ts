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
import { Contract, ContractBase } from "@aztec/aztec.js/contracts"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { AttestationFile } from "../../twitter/att_verifier_parsing/src/index.js"
import { ProofResult } from "@zkpassport/utils/dist/esm/index.js"
import type { MethodOptions } from "../ServiceBase.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { TeeSigner } from "@oxide/tee/types.js"
import type {
  BaseClaimInput,
  EmailClaimInput,
  DirectClaimInput,
  ZkProofClaimInput,
} from "@obsidion/core/types"

/**
 * Per-claim TEE context required by `ClaimService.claimPayment` when it
 * dispatches the paylink batch via `buildTeeOperation`. Constructed by
 * `PaylinkService.claimPaylink` (the router) and passed through to the
 * flavor leaf — leaves never build these themselves. Mirrors the
 * options-bag fields `TokenService.sendToken` accepts for its TEE flow,
 * with the addition of `amount` (sourced from the share-link `PaylinkParams`)
 * for the cross-check assertion the leaf runs after sim.
 */
export interface ClaimPaymentTeeContext {
  teeSigner: TeeSigner
  resolveSpendMetadata: SpendMetadataResolver
  tokenContract: Contract
  amount: bigint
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
    options: MethodOptions<ClaimPaymentTeeContext>,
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
