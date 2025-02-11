import { TokenAction, TokenInTxService } from "./tokens"

export type TransactionStatus = "pending" | "success" | "failed"

export type Transaction = {
  action: TokenAction
  token: TokenInTxService | null
  from?: string
  to?: string
  timestamp: number
  status: TransactionStatus
  txHash: string
}
