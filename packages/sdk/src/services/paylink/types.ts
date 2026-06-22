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
import { TxReceipt, TxHash } from "@aztec/aztec.js/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { AttestationFile } from "../../twitter/att_verifier_parsing/src/index.js"
import { ProofResult } from "@zkpassport/utils/dist/esm/index.js"
import type { MethodOptions } from "../ServiceBase.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import type { TokenService } from "../TokenService.js"
import type { PaylinkKeyMaterial } from "./paylinkKeys.js"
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
 *
 * Used by the parent plan's `kind: 'transfer'` paylink dispatch. U5 replaces
 * this with {@link ClaimSubmitContext}, which carries the higher-level
 * `tokenService` reference instead of the resolved `tokenContract` /
 * `resolveSpendMetadata` bag — the helper resolves both internally.
 */
export interface ClaimPaymentTeeContext {
  teeSigner: TeeSigner
  resolveSpendMetadata: SpendMetadataResolver
  tokenContract: Contract
  amount: bigint
}

/**
 * Shared submit context for the `outerCall` paylink dispatch path. Carries
 * the references the `preparePaylinkClaimSubmit` helper needs to resolve
 * the per-call fee, build the paylink-flavoured spend-metadata resolver,
 * and fetch the token contract / TEE signer.
 *
 * Constructed once by `PaylinkService.claimPaylink` (the router) AND by
 * `PaylinkService.refundPaylink`, then threaded into the helper. The four
 * `PaylinkClaimService` leaves consume `submitContext` instead of
 * reconstructing the bag themselves.
 *
 * `feePaymentMethod` is optional — the helper's resolution order is
 *   `options.sendOptions.fee.paymentMethod` →
 *   `submitContext.feePaymentMethod` →
 *   `wallet.getDefaultSendOptions(batchSender).fee.paymentMethod`
 * so the caller can omit it and let the wallet default win.
 */
export interface ClaimSubmitContext {
  tokenService: TokenService
  teeSigner: TeeSigner
  paylinkSecret: Fr
  paylinkInstance: ContractInstanceWithAddress
  paylinkKeys?: PaylinkKeyMaterial
  depositTxHash: TxHash
  feePaymentMethod?: FeePaymentMethod
}

/**
 * Shared interface for all paylink claim services (email, zkPassport, twitter).
 * Enables PaylinkService to route claims without `as any` casts.
 *
 * `submitContext` carries the TEE references the leaf threads through
 * `preparePaylinkClaimSubmit`; `options` is the standard `MethodOptions`
 * (caller's `sendOptions`, `operationId`, `kind`, `profile`, `isCancelled`).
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
