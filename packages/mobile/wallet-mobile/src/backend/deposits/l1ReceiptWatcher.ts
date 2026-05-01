import type { Hash } from "viem"

import {
  TX_CONFIRMATIONS,
  TX_POLL_INTERVAL_MS,
  TX_RECEIPT_TIMEOUT_MS,
} from "../../wallet/config"
import type { DepositRecord } from "./DepositStore"

type L1Receipt = {
  status: string
}

export interface L1ReceiptPublicClient<TReceipt extends L1Receipt = L1Receipt> {
  waitForTransactionReceipt(args: {
    hash: Hash
    confirmations: number
    pollingInterval: number
    timeout: number
  }): Promise<TReceipt>
}

interface L1ReceiptDepositStore {
  load(): Promise<void>
  list(): DepositRecord[]
  upsert(
    depositAddress: DepositRecord["depositAddress"],
    patch: Partial<DepositRecord> & Pick<DepositRecord, "phase">,
  ): Promise<DepositRecord>
}

interface L1ReceiptDepositTracker {
  track(
    depositAddress: DepositRecord["depositAddress"],
    opts: {
      l1TxHash: Hash
      l1ChainId: number
      amount: string
      tokenSymbol: string
    },
  ): Promise<void>
}

export async function waitForDepositL1Receipt<TReceipt extends L1Receipt>(
  publicClient: L1ReceiptPublicClient<TReceipt>,
  hash: Hash,
): Promise<TReceipt> {
  return publicClient.waitForTransactionReceipt({
    hash,
    confirmations: TX_CONFIRMATIONS,
    pollingInterval: TX_POLL_INTERVAL_MS,
    timeout: TX_RECEIPT_TIMEOUT_MS,
  })
}

export async function stallL1PendingDepositAfterReceiptFailure({
  hash,
  error,
  depositStore,
  depositTracker,
}: {
  hash: Hash
  error: unknown
  depositStore: L1ReceiptDepositStore
  depositTracker: L1ReceiptDepositTracker
}): Promise<DepositRecord | null> {
  await depositStore.load()
  const record = depositStore
    .list()
    .find(
      (candidate) =>
        candidate.phase === "l1_pending" &&
        candidate.l1TxHash.toLowerCase() === hash.toLowerCase(),
    )

  if (!record) return null

  const stalled = await depositStore.upsert(record.depositAddress, {
    phase: "stalled",
    error: receiptPollingErrorMessage(error),
  })

  await depositTracker.track(stalled.depositAddress, {
    l1TxHash: stalled.l1TxHash,
    l1ChainId: stalled.l1ChainId,
    amount: stalled.amount,
    tokenSymbol: stalled.tokenSymbol,
  })

  return stalled
}

function receiptPollingErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === "string" && error) return error
  return "Receipt polling failed"
}
