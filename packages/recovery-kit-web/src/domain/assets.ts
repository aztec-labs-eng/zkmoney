import type { EnvironmentId } from "./environment"
import type { ItemLifecycle } from "./lifecycle"

export interface AssetBase {
  id: string
  envId: EnvironmentId
  tokenSymbol: string
  /** Display amount in token units. */
  amount: string
  lifecycle: ItemLifecycle
  discoveredAt: string
}

export type DepositStuckState =
  | "sipa-approved"
  | "escrow-message-pending"
  | "absorbed-unclaimed"
  | "frozen-in-escrow"
  | "wrong-chain"

export type DepositExit =
  | { kind: "back-to-l1"; method: "sipa-recover" }
  | { kind: "forward"; method: "sweep" | "claim" | "top-up-and-sweep" }
  | { kind: "refund"; method: "refund-bundle" }

export interface DepositAsset extends AssetBase {
  kind: "deposit"
  stuckState: DepositStuckState
  /** Set only for wrong-chain SIPAs. */
  wrongChainId?: number
  /** Empty for honest dead ends: no fake action is offered. */
  exits: DepositExit[]
}

export type WithdrawalState = "ready-to-submit" | "submitted-pending" | "void-post-freeze"

export interface WithdrawalAsset extends AssetBase {
  kind: "withdrawal"
  state: WithdrawalState
  burnTxHash: string
  /** Relayer tip in token units; self-submission always pays 0. */
  processorTip: string
}

export type NoteStatus = "spendable" | "frozen" | "refunded"

export interface NoteBalanceAsset extends AssetBase {
  kind: "balance"
  noteStatus: NoteStatus
  noteCount: number
  /** Frozen notes only: refunds split into batches under this cap. */
  refundCapPerBatch?: string
  batchesRefunded?: number
  batchesTotal?: number
}

export type PaylinkStatus = "unclaimed" | "claimed" | "expired"

export interface PaylinkAsset extends AssetBase {
  kind: "paylink"
  role: "recipient" | "creator"
  status: PaylinkStatus
  claimedAt?: string
}

export type RecoverableAsset = DepositAsset | WithdrawalAsset | NoteBalanceAsset | PaylinkAsset

export type AssetKind = RecoverableAsset["kind"]
