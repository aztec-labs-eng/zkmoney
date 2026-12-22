import type { QueueStatus } from "@obsidion/sdk"
import type { OriginalFlowKind } from "@obsidion/core/types"
import type { TokenAction, TokenInTxService, PaylinkAction } from "./tokens"
import type { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Failure } from "../engine/errors"

export type FaucetAction = "faucet"

export type TransactionStatus = "pending" | "success" | "failed"

export type AccountCreationAction = "create_account" | "import_account"

export type BaseTransaction = {
  id: string
  timestamp: number
  status: TransactionStatus
  txHash: string
  operationId?: string
  detailedStatus?: QueueStatus
  progress?: number
  amountAtomic: bigint
  failure?: Failure
  startTime?: number
  endTime?: number
  estimatedDuration?: number
  description?: string
  kind?: OriginalFlowKind
  networkId?: string
  blockNumber?: number
  blockHash?: string
  tier?: TxStatus
  reorgEpoch?: number
  demotedAt?: number
  overdueAt?: number
}

export type TokenTransaction = BaseTransaction & {
  action: TokenAction
  token: TokenInTxService
  from?: string
  to?: string
  memo?: string
  senderL2Address?: string
  recipientL2Address?: string
  toTag?: string
  requestId?: string
}

export type ContractCallTransaction = BaseTransaction & {
  action: "contract_call"
  from: string
  to: string
  functionName: string
}
export type FaucetTransaction = BaseTransaction & {
  action: FaucetAction
  token: TokenInTxService
}

export type PaylinkTransaction = BaseTransaction & {
  action: PaylinkAction
  token?: TokenInTxService
  emailPaymentAction: PaylinkAction
  flavor: "direct" | "email" | "zk"
  from?: string
  to?: string
  payToEmailSecret?: string
  obsidionAccountAddress?: string
  partialAddress?: string
  fallbackSecret?: string
  fromClaimable?: number
  untilClaimable?: number
  refundableUntil?: number
  tokenAddress?: string
  paylink?: string
  memo?: string
  isRefunded?: boolean
  refundTxHash?: string
  refundKind?: "cancel" | "reclaim"
  isClaimed?: boolean
  claimedAt?: number
  claimedBy?: "self" | "chain"
  isMigrated?: boolean
}

export type LinkFacts = Omit<
  PaylinkTransaction,
  Exclude<keyof BaseTransaction, "networkId"> | "action" | "emailPaymentAction"
>

export function isPaylinkTransaction(tx: Transaction): tx is PaylinkTransaction {
  return (tx as PaylinkTransaction).emailPaymentAction !== undefined
}

export type AccountCreationTransaction = BaseTransaction & {
  action: AccountCreationAction
  accountAddress?: string
  isDevMode?: boolean
  hasEmail?: boolean
}

export type Transaction =
  | TokenTransaction
  | FaucetTransaction
  | PaylinkTransaction
  | AccountCreationTransaction
  | ContractCallTransaction
