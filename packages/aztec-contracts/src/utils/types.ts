import { type AztecAddress } from "@aztec/stdlib/aztec-address"
import { JwtInput } from "../email/utils.js"
import { FPCPaymentType } from "../services/index.js"

export enum AUTH_TYPE {
  WEB_AUTHN = 1,
  ECDSA_K256 = 2,
  SCHNORR = 3,
  MULTISIG = 4,
  DEV = 5,
  ECDSA_R256 = 6,
}

export enum MODULE_ID {
  AUTH = 0,
  RECOVERY = 1,
  DELEGATE = 2,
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
  payToEmailSecret: string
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
  payToEmailSecret: string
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

export type AutoShieldTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
}

export type RecoveryTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
}

export type AccountTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
}

export enum FPC {
  SPONSOR_FPC = "sponsorFPC",
  FPC_CONTRACT = "fpcContract",
  OBSIDION_DEPLOYER_FPC = "obsidionDeployerFPC",
}

/**
 * Request to deploy a new FPC contract
 */
export interface DeployFPCRequest {
  /** Token address this FPC will accept for fee payments */
  assetAddress: string
  /** Payment type identifier (USDC, EURC, etc.) */
  paymentType: FPCPaymentType
  /** Owner address of the FPC */
  ownerAddress: string
}

/**
 * Response after deploying an FPC
 */
export interface DeployFPCResponse {
  /** Address of the deployed FPC */
  fpcAddress: string
  /** Payment type */
  paymentType: FPCPaymentType
  /** Asset address */
  assetAddress: string
  /** Transaction hash */
  txHash: string
}

/**
 * Request to bridge fee juice from L1 to L2
 */
export interface BridgeFeeJuiceRequest {
  /** L2 recipient address (usually an FPC address) */
  recipient: string
  /** Amount of fee juice to bridge (in wei) */
  amount: string
}

/**
 * Response containing claim secrets for bridged fee juice
 */
export interface BridgeFeeJuiceResponse {
  /** Amount that can be claimed on L2 */
  claimAmount: string
  /** Secret needed to claim (hex string) */
  claimSecret: string
  /** Message hash on L1 (hex string) */
  messageHash: string
  /** Message leaf index */
  messageLeafIndex: string
  /** L2 recipient address */
  recipient: string
  /** Estimated time until claimable (seconds) */
  estimatedWaitTime: number
}

/**
 * Request to get FPC address by payment type
 */
export interface GetFPCRequest {
  paymentType: FPCPaymentType
}

/**
 * Response with FPC details
 */
export interface GetFPCResponse {
  fpcAddress: string | null
  paymentType: FPCPaymentType
  assetAddress?: string
}
