export type {
  EmailCommitmentInput,
  CommitmentInput,
  PayLinkAsset,
  BaseClaimInput,
  DirectClaimInput,
  ZkProofClaimInput,
  PaylinkWindow,
} from "@obsidion/core/types"

import type { Account } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractBase } from "@aztec-labs/aztec.js/contracts"
import type { TxReceipt, TxHash } from "@aztec-labs/aztec.js/tx"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { MethodOptions } from "../ServiceBase.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { TokenService } from "../token/TokenService.js"
import type { PaylinkKeyMaterial } from "./escrow/paylinkKeys.js"
import type { DirectClaimInput, ZkProofClaimInput } from "@obsidion/core/types"

export interface ClaimSubmitContext {
  tokenService: TokenService
  teeSigner: RegisteredTeeSigner
  paylinkInstance: ContractInstanceWithAddress
  paylinkKeys: PaylinkKeyMaterial
  depositTxHash?: TxHash
  feePaymentMethod?: FeePaymentMethod
  transferMeta?: Fr[]
  claimTerms?: Fr[]
}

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

export type ClaimInput = DirectClaimInput | ZkProofClaimInput

export function isZkProofClaimInput(proof: ClaimInput): proof is ZkProofClaimInput {
  if (typeof proof !== "object" || proof === null || !("zkProof" in proof)) return false
  const zk = (proof as ZkProofClaimInput).zkProof
  return zk != null && typeof zk === "object"
}
