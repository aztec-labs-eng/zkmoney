import { bestEffort } from "@obsidion/core/errors"
import { QueueStatus } from "@obsidion/sdk"
import {
  hasBlockMoved,
  INCLUDED_TIERS,
  isRevertedInclusion,
  type ReorgNodeLike,
  type ReorgTxReceiptLike,
} from "../../core/services/chain/receiptTypes"
import { loadRecords, timeKey } from "../store/persistentStore"
import { PENDING, unfinalizedBefore, type Transfers } from "../transfers/transfers"
import type { Withdrawals } from "../withdrawals/withdrawals"
import type { Operations } from "../operations/operations"
import type { OperationRecord } from "../operations/operationTransition"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import type { Transaction } from "../../types"
import { stampedOn } from "../../types/networkStamp"
import { makeLimiter } from "../../utils/makeLimiter"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { MAX_TX_LIFETIME } from "@aztec-labs/constants"

export type ReorgTransactionStore = Pick<
  Transfers,
  "where" | "apply" | "anchorByHash" | "demoteByTxHash" | "settleByHash"
>
export type ReorgWithdrawalStore = Pick<Withdrawals, "all" | "apply">
export type ReorgOperationStore = Pick<Operations, "view" | "apply">

export interface ReorgChain {
  node: ReorgNodeLike
  networkId: string
}

export interface ReorgPassDeps {
  transactionStorage?: ReorgTransactionStore
  withdrawalStorage?: ReorgWithdrawalStore
  operationStorage?: ReorgOperationStore
  concurrency?: number
  now: () => number
}

export interface ReorgPassSummary {
  checked: number
  demoted: number
  failed: number
  reConfirmed: number
}

const DEFAULT_CONCURRENCY = 8
export const REORG_MARGIN_MS = MAX_TX_LIFETIME * 1000
export const REORG_BACKLOG = 32
const DROPPED_SETTLE_MS = 5 * 60_000

export const REORG_GRACE_MS = 90_000

const cannotLand = (startedAt: number, failedAt: number | undefined, now: number) =>
  now >= Math.max(startedAt + REORG_MARGIN_MS, failedAt ?? 0) + DROPPED_SETTLE_MS

export function reorgPass(deps: ReorgPassDeps): (chain: ReorgChain) => Promise<ReorgPassSummary> {
  const { now } = deps
  let rowsAfter: Transaction | undefined
  let opsAfter: OperationRecord | undefined

  return async function runPass({ node, networkId }: ReorgChain): Promise<ReorgPassSummary> {
    const summary: ReorgPassSummary = { checked: 0, demoted: 0, failed: 0, reConfirmed: 0 }
    const limit = makeLimiter(deps.concurrency ?? DEFAULT_CONCURRENCY)

    const fetchReceipt = async (txHash: string): Promise<ReorgTxReceiptLike | null> => {
      summary.checked++
      return (await bestEffort("tx.receiptUnread", node.getTxReceipt(txHash))) ?? null
    }

    const jobs: Promise<void>[] = []
    const push = (fn: () => Promise<void>) => {
      jobs.push(bestEffort("storage.unavailable", limit(fn)))
    }

    const txStore = deps.transactionStorage
    if (txStore) {
      const since = now() - REORG_MARGIN_MS
      const [recent, pending, older] = await Promise.all([
        loadRecords(txStore.where("time", { after: timeKey(since) })),
        loadRecords(txStore.where("pending", PENDING)),
        loadRecords(
          txStore.where(
            "unfinalized",
            unfinalizedBefore(networkId, since, REORG_BACKLOG, rowsAfter),
          ),
        ),
      ])
      rowsAfter = older.length === REORG_BACKLOG ? older[older.length - 1] : undefined
      const read = new Map([...recent, ...pending, ...older].map((row) => [row.id, row]))
      const rows = [...read.values()].filter(
        (tx) =>
          !!tx.txHash &&
          tx.tier !== TxStatus.FINALIZED &&
          tx.detailedStatus !== QueueStatus.CANCELLED &&
          stampedOn(tx, networkId),
      )
      const byTx = new Map<string, Transaction[]>()
      for (const row of rows) {
        const key = row.txHash.toLowerCase()
        byTx.set(key, [...(byTx.get(key) ?? []), row])
      }
      for (const txRows of byTx.values()) {
        push(() => reconcileTxRow(txStore, txRows, fetchReceipt, summary))
      }
    }

    const opStore = deps.operationStorage
    if (opStore) {
      const since = now() - REORG_MARGIN_MS
      const ended = opStore.view
        .get()
        .records.filter(
          (r) =>
            !!r.txHash &&
            !r.resumable &&
            !r.finalized &&
            (r.state === "settled" || r.state === "failed"),
        )
      const recent = ended.filter((r) => (r.endedAt ?? 0) >= since)
      const byEnd = (a: OperationRecord, b: OperationRecord) =>
        (a.endedAt ?? 0) - (b.endedAt ?? 0) || a.operationId.localeCompare(b.operationId)
      const backlog = ended.filter((r) => (r.endedAt ?? 0) < since).sort(byEnd)
      const after = opsAfter
      const from = after
        ? Math.max(
            0,
            backlog.findIndex((r) => byEnd(r, after) > 0),
          )
        : 0
      const older = backlog.slice(from, from + REORG_BACKLOG)
      opsAfter = older.length === REORG_BACKLOG ? older[older.length - 1] : undefined
      for (const op of [...recent, ...older]) {
        push(() => reconcileOperation(opStore, op, fetchReceipt, summary))
      }
    }

    const withdrawalStore = deps.withdrawalStorage
    if (withdrawalStore) {
      const rows = (await withdrawalStore.all()).filter(
        (r) =>
          !!r.l2TxHash &&
          r.phase !== "done" &&
          (r.phase !== "failed" || !!r.droppedBurn) &&
          r.phase !== "submitting" &&
          stampedOn(r, networkId),
      )
      for (const row of rows) {
        push(() => reconcileWithdrawal(withdrawalStore, row, fetchReceipt, summary))
      }
    }

    await Promise.all(jobs)
    return summary
  }

  async function reconcileTxRow(
    store: ReorgTransactionStore,
    rows: readonly Transaction[],
    fetchReceipt: (txHash: string) => Promise<ReorgTxReceiptLike | null>,
    summary: ReorgPassSummary,
  ): Promise<void> {
    const txHash = rows[0].txHash
    const isDemoted = (row: Transaction) => row.status === "pending" && (row.reorgEpoch ?? 0) > 0

    const receipt = await fetchReceipt(txHash)
    if (!receipt) return
    const status = receipt.status
    const included =
      !isRevertedInclusion(receipt) && (status === TxStatus.FINALIZED || INCLUDED_TIERS.has(status))
    const row = rows.find((r) => (r.status === "success") !== included) ?? rows[0]
    const epoch = row.reorgEpoch
    const demoted = isDemoted(row)

    const writeAnchor = async (tier: TxStatus) => {
      const changed =
        row.tier !== tier ||
        (receipt.blockNumber !== undefined && row.blockNumber !== receipt.blockNumber) ||
        (receipt.blockHash !== undefined && row.blockHash !== receipt.blockHash)
      if (!changed) return
      await store.anchorByHash(txHash, {
        tier,
        blockNumber: receipt.blockNumber,
        blockHash: receipt.blockHash,
      })
    }

    if (status === TxStatus.DROPPED || isRevertedInclusion(receipt)) {
      if (row.status === "failed") {
        const final =
          status === TxStatus.FINALIZED ||
          (status === TxStatus.DROPPED && cannotLand(row.timestamp, row.endTime, now()))
        if (final) await writeAnchor(status)
      } else {
        if (demoted) {
          await store.settleByHash(txHash, QueueStatus.FAILED, now(), epoch)
        } else {
          await store.demoteByTxHash(txHash, { terminal: "failed" })
        }
        summary.failed++
      }
      return
    }

    const canCorrectFailed = receipt.executionResult === TxExecutionResult.SUCCESS

    if (included) {
      if (row.status === "success") {
        if (status !== TxStatus.FINALIZED && hasBlockMoved(row, receipt)) {
          await store.demoteByTxHash(txHash)
          summary.demoted++
          return
        }
        await writeAnchor(status)
      } else {
        if (row.status === "failed" && !canCorrectFailed) return
        await writeAnchor(status)
        await store.settleByHash(txHash, QueueStatus.SUCCESS, now(), epoch)
        summary.reConfirmed++
      }
      return
    }

    if (status === TxStatus.PENDING) {
      if (row.status === "success") {
        await store.demoteByTxHash(txHash)
        summary.demoted++
        return
      }
      for (const r of rows) {
        const graceEnd = r.demotedAt === undefined ? undefined : r.demotedAt + REORG_GRACE_MS
        if (!isDemoted(r) || r.overdueAt !== undefined || graceEnd === undefined) continue
        if (now() >= graceEnd)
          await store.apply(r.id, { type: "overdue", at: now(), epoch: r.reorgEpoch })
      }
      return
    }
  }

  async function reconcileOperation(
    store: ReorgOperationStore,
    op: OperationRecord,
    fetchReceipt: (txHash: string) => Promise<ReorgTxReceiptLike | null>,
    summary: ReorgPassSummary,
  ): Promise<void> {
    const receipt = await fetchReceipt(op.txHash as string)
    if (!receipt) return
    const { status } = receipt
    const included = status === TxStatus.FINALIZED || INCLUDED_TIERS.has(status)
    const failed = status === TxStatus.DROPPED || isRevertedInclusion(receipt)
    const final =
      op.state === "settled"
        ? status === TxStatus.FINALIZED && !failed
        : (status === TxStatus.FINALIZED && failed) ||
          (status === TxStatus.DROPPED && cannotLand(op.startedAt, op.endedAt, now()))
    if (final) {
      await store.apply(op.operationId, { type: "finalized" })
    } else if (
      op.state === "settled"
        ? failed || status === TxStatus.PENDING
        : included && receipt.executionResult === TxExecutionResult.SUCCESS
    ) {
      if (!(await store.apply(op.operationId, { type: "demoted" }))) return
      if (op.state === "settled") summary.demoted++
      else summary.reConfirmed++
    }
  }

  async function reconcileWithdrawal(
    store: ReorgWithdrawalStore,
    row: WithdrawalRecord,
    fetchReceipt: (txHash: string) => Promise<ReorgTxReceiptLike | null>,
    summary: ReorgPassSummary,
  ): Promise<void> {
    const txHash = row.l2TxHash as string
    const receipt = await fetchReceipt(txHash)
    if (!receipt) return
    const status = receipt.status

    if (row.phase === "failed") {
      const included = status === TxStatus.FINALIZED || INCLUDED_TIERS.has(status)
      if (!included || receipt.executionResult !== TxExecutionResult.SUCCESS) return
      if (!(await store.apply(row.localId, { type: "revived" }))) return
      summary.reConfirmed++
      return
    }

    if (status === TxStatus.DROPPED) {
      if (row.burnDroppedAt === undefined) {
        await store.apply(row.localId, { type: "burnDropped", at: now() })
        return
      }
      if (now() - row.burnDroppedAt < DROPPED_SETTLE_MS) return
    }

    if (status === TxStatus.DROPPED || isRevertedInclusion(receipt)) {
      if (!(await store.apply(row.localId, { type: "demoted", droppedBurn: true }))) return
      summary.failed++
    } else if (status === TxStatus.PENDING) {
      if (!(await store.apply(row.localId, { type: "demoted" }))) return
      summary.demoted++
    } else if (row.burnDroppedAt !== undefined) {
      await store.apply(row.localId, { type: "burnDropped", at: undefined })
    }
  }
}
