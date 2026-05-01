import { QueueStatus } from "@obsidion/sdk"
import type { TxKind } from "@obsidion/proving-progress"
import { TokenAction, TokenInTxService, EmailPaymentAction } from "./tokens"

export type TransactionType = "emailPayment" | "token"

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
  // U1 (async-send synth-row): caller-supplied opId threaded from React → wallet.sendTx so
  // proving-progress stage events can be correlated to this row before/after submit. Required
  // for the in-memory queue→storage write-through bridge in TxLifecycleService; absence means
  // the row pre-dates async-send and the bridge skips it.
  operationId?: string
  detailedStatus?: QueueStatus
  progress?: number
  error?: string
  startTime?: number
  endTime?: number
  estimatedDuration?: number
  description?: string
  /**
   * Optional tx kind tag — distinguishes the original `'send'` from
   * `'cancel'` / `'speedup'` race-leg rows so the activity feed can render
   * them differently (paired under the original; smaller/indented). Default
   * `'send'` on read for back-compat with legacy persisted records that
   * pre-date U10.
   */
  kind?: TxKind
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
  | AccountCreationTransaction
  | ContractCallTransaction
