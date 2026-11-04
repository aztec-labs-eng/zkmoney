import { QueueStatus } from "@obsidion/core/constants"
import type { Transaction, TransactionStatus } from "../types/transactions"
import type { Failure } from "./errors"

/**
 * What changes an activity row's status or its reorg anchors. The flow that started a row writes `sent`, `settled` and `failed`; the chain writes `confirmed`,
 * `demoted` and `anchored`; boot writes `interrupted`. `epoch` is the row's `reorgEpoch` when the
 * writer read it; absent, it is 0, where every row starts.
 */
export type ActivityEvent =
  | { type: "sent"; txHash: string }
  | { type: "settled"; at: number; txHash?: string; epoch?: number }
  | { type: "failed"; at: number; failure: Failure; epoch?: number }
  | { type: "interrupted" }
  | {
      type: "confirmed"
      at: number
      status: QueueStatus.SUCCESS | QueueStatus.FAILED
      epoch?: number
    }
  | { type: "demoted"; at: number; terminal?: "failed" }
  | { type: "anchored"; tier: Transaction["tier"]; blockNumber?: number; blockHash?: string }

/**
 * The one place a row's status and anchors change; `undefined` leaves it as it is.
 * - A cancelled row never changes.
 * - A `settled`, `failed` or `confirmed` from another epoch than the row's is ignored, so a write a
 *   reorg overtook never lands.
 * - A flow settles or fails a pending row only; the chain may correct a terminal one.
 * - A row takes one hash, while pending, and succeeds only with one.
 */
export function activityTransition(
  row: Transaction,
  event: ActivityEvent,
): Transaction | undefined {
  if (row.detailedStatus === QueueStatus.CANCELLED) return undefined
  const epoch = row.reorgEpoch ?? 0
  if (FENCED.has(event.type) && ((event as { epoch?: number }).epoch ?? 0) !== epoch) {
    return undefined
  }
  const pending = row.status === "pending"
  switch (event.type) {
    case "sent":
      if (!pending || row.txHash) return undefined
      return { ...row, txHash: event.txHash, detailedStatus: QueueStatus.MINING }
    case "settled": {
      const txHash = row.txHash || event.txHash
      if (!pending || !txHash) return undefined
      return { ...row, txHash, ...ended("success", event.at) }
    }
    case "failed":
      if (!pending) return undefined
      return { ...row, ...ended("failed", event.at), failure: event.failure }
    case "interrupted":
      if (!pending || row.txHash) return undefined
      return {
        ...row,
        status: "failed",
        detailedStatus: QueueStatus.FAILED,
        failure: { code: "tx.interrupted" },
      }
    case "confirmed":
      if (event.status === QueueStatus.SUCCESS && !row.txHash) return undefined
      return {
        ...row,
        ...ended(event.status === QueueStatus.SUCCESS ? "success" : "failed", event.at),
      }
    case "demoted":
      return event.terminal === "failed"
        ? { ...row, ...ended("failed", event.at), reorgEpoch: epoch + 1 }
        : {
            ...row,
            status: "pending",
            detailedStatus: QueueStatus.PENDING,
            endTime: undefined,
            reorgEpoch: epoch + 1,
          }
    case "anchored":
      return {
        ...row,
        tier: event.tier,
        blockNumber: event.blockNumber ?? row.blockNumber,
        blockHash: event.blockHash ?? row.blockHash,
      }
  }
}

const FENCED = new Set<ActivityEvent["type"]>(["settled", "failed", "confirmed"])

/** The fields only `activityTransition` writes. */
const OWNED = [
  "status",
  "detailedStatus",
  "progress",
  "endTime",
  "failure",
  "txHash",
  "reorgEpoch",
  "tier",
  "blockNumber",
  "blockHash",
]

/** `next` with `row`'s fields that only `activityTransition` writes. */
export function keepOwned(row: Transaction, next: Transaction): Transaction {
  const out: Record<string, unknown> = { ...next }
  const from = row as Record<string, unknown>
  for (const field of OWNED) {
    if (field in from) out[field] = from[field]
    else delete out[field]
  }
  return out as Transaction
}

function ended(status: TransactionStatus, at: number) {
  return {
    status,
    detailedStatus: status === "success" ? QueueStatus.SUCCESS : QueueStatus.FAILED,
    progress: 100,
    endTime: at,
  }
}
