import type { PaylinkActionEnum } from "@obsidion/core/constants"
import type { Transfers } from "../engine/transfers/transfers"
import type { TokenInTxService } from "../types/tokens"

export interface ITagForwardResolver {
  resolveL2(tag: string, rollupId: string): Promise<{ l2Address: string } | null>
}

export type ContactsByL2 = {
  findByL2Address(addr: string): Promise<{ tag: string; autoAdded?: boolean } | null>
  registerL2?(args: { tag: string; l2Address: string }): Promise<void>
  approveL2?(l2Address: string): Promise<void>
}

export type TransactionStoreWrites = Pick<Transfers, "allByHash" | "backfillMemo" | "record">

export type NewPaylinkPayoutTx = {
  action: PaylinkActionEnum.CLAIM | PaylinkActionEnum.CLAIM_BACK
  txHash: string
  flavor: "direct" | "email"
  token: TokenInTxService
  amountAtomic: bigint
  timestamp: number
  blockNumber: number
  memo?: string
  networkId: string
}

export type NewIncomingTokenTx = {
  action?: "send" | "receive"
  txHash: string
  from: string
  senderL2Address: string
  to: string
  recipientL2Address?: string
  token: TokenInTxService
  timestamp: number
  memo?: string
  blockNumber?: number
  requestId?: string
  networkId: string
  amountAtomic: bigint
}
