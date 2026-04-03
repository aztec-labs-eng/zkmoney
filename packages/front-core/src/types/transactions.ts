import { QueueStatus } from "@obsidion/sdk"
import {
  TokenAction,
  TokenInTxService,
  EmailPaymentAction,
  EmailRegistryAction,
  IdentityRegistryAction,
} from "./tokens"

export type TransactionType = "emailPayment" | "emailRegistry" | "identityRegistry" | "token"

// Add a new action type for faucet transactions
export type FaucetAction = "faucet"
export enum FaucetActionEnum {
  FAUCET = "faucet",
}

export type TransactionStatus = "pending" | "success" | "failed"

export type AccountCreationAction = "create_account" | "import_account"
// More detailed status that mirrors the queue status

// Base transaction type with common fields
export type BaseTransaction = {
  timestamp: number
  status: TransactionStatus
  txHash: string
  // Real-time tracking fields
  queueId?: string
  detailedStatus?: QueueStatus
  progress?: number
  error?: string
  startTime?: number
  endTime?: number
  estimatedDuration?: number
  description?: string
}

// Token-related transaction
export type TokenTransaction = BaseTransaction & {
  action: TokenAction
  token: TokenInTxService
  from?: string
  to?: string
}

export type ContractCallTransaction = BaseTransaction & {
  action: "contract_call"
  from: string
  to: string
  functionName: string
}
// Add new Faucet transaction type
export type FaucetTransaction = BaseTransaction & {
  action: FaucetAction
  token: TokenInTxService
  // We could add additional faucet-specific fields here if needed
}

// Email payment transaction
export type EmailPaymentTransaction = BaseTransaction & {
  action: EmailPaymentAction
  token?: TokenInTxService
  emailPaymentAction: EmailPaymentAction
  from?: string
  to?: string
  payToEmailSecret?: string
  obsidionAccountAddress?: string
  partialAddress?: string
  tokenAddress?: string
  paylink?: string
  isRefunded?: boolean
  isClaimed?: boolean
}

// Email registry transaction
export type EmailRegistryTransaction = BaseTransaction & {
  emailRegistryAction: EmailRegistryAction
  action: EmailRegistryAction
}

// Identity registry transaction
export type IdentityRegistryTransaction = BaseTransaction & {
  identityRegistryAction: IdentityRegistryAction
  action: IdentityRegistryAction
}
export type AccountCreationTransaction = BaseTransaction & {
  action: AccountCreationAction
  accountAddress?: string
  isDevMode?: boolean
  hasEmail?: boolean
}

// Union type for all transaction types
export type Transaction =
  | TokenTransaction
  | FaucetTransaction
  | EmailPaymentTransaction
  | EmailRegistryTransaction
  | IdentityRegistryTransaction
  | AccountCreationTransaction
  | ContractCallTransaction
