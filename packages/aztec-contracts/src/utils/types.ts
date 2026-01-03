import { type AztecAddress } from "@aztec/stdlib/aztec-address"
import { JwtInput } from "../email/utils.js"

export enum AUTH_TYPE {
  WEB_AUTHN = 1,
  ECDSA_K256 = 2,
  SCHNORR = 3,
  MULTISIG = 4,
  DEV = 5,
  ECDSA_R256 = 6,
}

export interface EmailParams {
  emailRegistryAddr: AztecAddress
  processedJwt: JwtInput
}

/**
 * Base transaction result type with common fields
 */
export type BaseTransactionResult = {
  txHash: string
  revertReason?: {
    functionErrorStack?: {
      functionSelector?: string
    }[]
  }
}

/**
 * Email Registry transaction result
 */
export type EmailRegistryResult = BaseTransactionResult & {
  email: string
}

/**
 * Identity Registry transaction result
 */
export type IdentityRegistryResult = BaseTransactionResult

/**
 * Pay-to-Email transaction results
 */
export type PayToEmailSendResult = BaseTransactionResult & {
  email: string | null
}

export type PayToEmailCreateResult = BaseTransactionResult & {
  escrowSecret: string
  senderAddress: string
  partialAddress: string
  email: string
}

export type PayToEmailClaimResult = BaseTransactionResult
export type PayToEmailRefundResult = BaseTransactionResult

/**
 * Service transaction promise types
 */
export type EmailTransactionResult = {
  txPromise: Promise<EmailRegistryResult>
  txHash: Promise<string>
}

export type EmailRemoveTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
}

export type IdentityTransactionResult = {
  txPromise: Promise<IdentityRegistryResult>
  txHash: Promise<string>
}

export type PayToEmailSendTransactionResult = {
  txPromise: Promise<PayToEmailSendResult>
  txHash: Promise<string>
}

export type PayToEmailCreateTransactionResult = {
  txPromise: Promise<PayToEmailCreateResult>
  txHash: Promise<string>
  escrowSecret: string
  senderAddress: string
  partialAddress: string
  email: string
  tokenAddress: string
}

export type PayToEmailClaimTransactionResult = {
  txPromise: Promise<PayToEmailClaimResult>
  txHash: Promise<string>
}

export type PayToEmailRefundTransactionResult = {
  txPromise: Promise<PayToEmailRefundResult>
  txHash: Promise<string>
}

export type TokenTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
}

export enum FPC {
  SPONSOR_FPC = "sponsorFPC",
  FPC_CONTRACT = "fpcContract",
  OBSIDION_DEPLOYER_FPC = "obsidionDeployerFPC",
}
