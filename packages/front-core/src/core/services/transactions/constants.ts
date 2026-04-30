// Transaction Service Constants
import {
  TokenActionEnum,
  TransactionStatusEnum,
  QueueStatus,
  OtherActionEnum,
  Network,
} from "@obsidion/sdk"
import { NetworkStorage } from "../../storages"

// Progress values
export const TRANSACTION_PROGRESS = {
  COMPLETE: 100,
  INITIAL: 0,
} as const

export const TOKEN_ACTIONS = {
  // Token actions
  SEND: TokenActionEnum.SEND,
} as const

export const TRANSACTION_ACTIONS = {
  FAUCET: OtherActionEnum.FAUCET,
  CONTRACT_CALL: OtherActionEnum.CONTRACT_CALL,
} as const

export const TRANSACTION_STATUS = {
  PENDING: TransactionStatusEnum.PENDING,
  SUCCESS: TransactionStatusEnum.SUCCESS,
  FAILED: TransactionStatusEnum.FAILED,
} as const

// Queue status values - using enums
export const QUEUE_STATUS = {
  PENDING: QueueStatus.PENDING,
  SUCCESS: QueueStatus.SUCCESS,
  FAILED: QueueStatus.FAILED,
} as const

// Log prefixes
export const LOG_PREFIX = "[TransactionStorage]" as const

// ─── Activity-row visibility thresholds (U10) ────────────────────────────────
//
// Drive the per-row `canShowCancel` / `canShowSpeedUp` flags from `submittedAt`.
// Both default values are tuned for the wallet's current product brief; the
// activity feed reads them at render time.
//
// `canShowCancel = !terminal && pendingTxStore.has(txHash) && now - submittedAt >= CANCEL_VISIBLE_THRESHOLD_MS`
// `canShowSpeedUp = !terminal && pendingTxStore.has(txHash) && now - submittedAt >= SPEEDUP_VISIBLE_THRESHOLD_MS`
//
// The Speed-Up delay (20s) deliberately suppresses the "stuck" affordance for
// healthy txs that are still mining within the typical L2 inclusion window;
// Cancel is exposed immediately because a user changing their mind has no
// floor to wait for.
export const CANCEL_VISIBLE_THRESHOLD_MS = 0
export const SPEEDUP_VISIBLE_THRESHOLD_MS = 20_000

// util mtehod to get estimated time for a transaction
export const getEstTime = async (time?: number) => {
  const network = await NetworkStorage.get().getNetwork()
  return network.type === Network.TESTNET ? time || 180000 : 20000 // 20 secs for sandbox
}
