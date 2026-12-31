// Receipt-driven reorg layer. One pass rewrites every non-finalized txHash-bearing record on the
// active network from its receipt: demote on regression, quiet re-confirm on re-inclusion,
// terminal-fail on drop/revert, anchor + tier rewrite as the chain advances. The session's reorg
// Task (engine/runtime/reorg.ts) runs the passes — the receipt is the source of truth, so reorgs
// need no separate detection channel. Each outcome lands on its record, where the bell reads it.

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
import { broadcastJobs, reopenBroadcast, type BroadcastWrites } from "../deposits/sipaBroadcasts"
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

/** What a pass reads the chain through. */
export interface ReorgChain {
  node: ReorgNodeLike
  /** Only records stamped with it are checked: a node that never saw a hash reads it as dropped. */
  networkId: string
}

export interface ReorgPassDeps {
  /** Injected store surfaces; an omitted store's surface is skipped. */
  transactionStorage?: ReorgTransactionStore
  withdrawalStorage?: ReorgWithdrawalStore
  /**
   * This device's operations: a reorg of one's transaction reopens it, and `resolveSent` then
   * settles or fails it again. A resumable one is skipped unless `broadcasts` holds the landed job
   * it ran for: its owner's Task ends it. No alert speaks for them: the bell shows the operation.
   */
  operationStorage?: ReorgOperationStore
  /** The deposit addresses' broadcasts: a landed one reopens with its operation, for its Task. */
  broadcasts?: Omit<BroadcastWrites, "now">
  concurrency?: number
  /** The page's wall time, ms epoch. */
  now: () => number
}

export interface ReorgPassSummary {
  checked: number
  demoted: number
  failed: number
  reConfirmed: number
}

const DEFAULT_CONCURRENCY = 8
/**
 * How far back a pass reads every row and ended operation, the transaction's lifetime: the chain
 * can't include it once that has passed. An older record is read until the chain fixes its fate.
 */
export const REORG_MARGIN_MS = MAX_TX_LIFETIME * 1000
/**
 * How many rows, and how many operations, older than the margin a pass reads, oldest first and
 * resuming where the last pass stopped. Rows saved before the `unfinalized` index carry no tier, so
 * they all start in it and leave over a few passes.
 */
export const REORG_BACKLOG = 32
/**
 * How long a transaction must keep reading dropped before its failure counts: a withdrawal's burn
 * before the record fails, a failed payment before it leaves the walk. Ten polls and about four
 * mainnet slots, so a replica trailing by blocks has caught up: failing late costs nothing, failing
 * a burn that landed reports funds lost. Measured from a time the record keeps, so it spans page
 * loads.
 */
const DROPPED_SETTLE_MS = 5 * 60_000

/** How long a demoted payment may wait to be included again before the bell reports it failed. */
export const REORG_GRACE_MS = 90_000

/**
 * Whether a failed transaction that reads dropped can no longer be included: the settle window has
 * passed since its lifetime from `startedAt` ended and since it failed at `failedAt`, so a replica
 * trailing by blocks has seen a landing just before the deadline.
 */
const cannotLand = (startedAt: number, failedAt: number | undefined, now: number) =>
  now >= Math.max(startedAt + REORG_MARGIN_MS, failedAt ?? 0) + DROPPED_SETTLE_MS

/**
 * Each call of the returned pass reads every record whose fate the chain can still change. Its
 * caller runs one call at a time.
 */
export function reorgPass(deps: ReorgPassDeps): (chain: ReorgChain) => Promise<ReorgPassSummary> {
  const { now } = deps
  /** The last older row and operation a pass read, where the next one resumes; none starts over. */
  let rowsAfter: Transaction | undefined
  let opsAfter: OperationRecord | undefined

  return async function runPass({ node, networkId }: ReorgChain): Promise<ReorgPassSummary> {
    const summary: ReorgPassSummary = { checked: 0, demoted: 0, failed: 0, reConfirmed: 0 }
    const limit = makeLimiter(deps.concurrency ?? DEFAULT_CONCURRENCY)

    // A failed read is null: the record stays unchanged and never classifies as dropped.
    const fetchReceipt = async (txHash: string): Promise<ReorgTxReceiptLike | null> => {
      summary.checked++
      return (await bestEffort("tx.receiptUnread", node.getTxReceipt(txHash))) ?? null
    }

    const jobs: Promise<void>[] = []
    const push = (fn: () => Promise<void>) => {
      jobs.push(bestEffort("storage.unavailable", limit(fn)))
    }

    // --- Activity rows: every txHash-bearing row across all kinds, including
    // failed rows for the re-inclusion corrective path. CANCELLED rows were aborted before
    // submit and carry no receipt to reconcile. A transaction's rows move together and are
    // reconciled as one.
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
      /** The address of each landed broadcast, by the operation that holds its hash. */
      const landed = new Map(
        broadcastJobs(deps.broadcasts?.store.view.get().records ?? []).flatMap((job) =>
          job.state === "landed" && job.operationId ? [[job.operationId, job.address]] : [],
        ),
      )
      const reopen = async ({ operationId }: OperationRecord) => {
        const address = landed.get(operationId)
        return deps.broadcasts && address
          ? reopenBroadcast(deps.broadcasts, address, operationId)
          : !!(await opStore.apply(operationId, { type: "demoted" }))
      }
      const ended = opStore.view
        .get()
        .records.filter(
          (r) =>
            !!r.txHash &&
            (!r.resumable || landed.has(r.operationId)) &&
            !r.finalized &&
            (r.state === "settled" || r.state === "failed"),
        )
      const recent = ended.filter((r) => (r.endedAt ?? 0) >= since)
      const byEnd = (a: OperationRecord, b: OperationRecord) =>
        (a.endedAt ?? 0) - (b.endedAt ?? 0) || a.operationId.localeCompare(b.operationId)
      const backlog = ended.filter((r) => (r.endedAt ?? 0) < since).sort(byEnd)
      // Resumes by order, so the last one read may have left the list since.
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
        push(() => reconcileOperation(opStore, op, reopen, fetchReceipt, summary))
      }
    }

    // Withdrawals: post-mine phases re-verify the burn receipt, and a dropped-burn failure stays
    // in the walk so its burn showing up revives it. Phase advancement stays owned by the
    // withdrawal tracker.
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
    // Demoted by the reorg layer: pending with a bumped epoch.
    const isDemoted = (row: Transaction) => row.status === "pending" && (row.reorgEpoch ?? 0) > 0

    const receipt = await fetchReceipt(txHash)
    if (!receipt) return
    const status = receipt.status
    // Rows filed in different passes can disagree. The row the receipt moves stands for the
    // transaction: one not yet successful when the chain includes it, a successful one otherwise.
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
        // A failed row leaves the walk once the chain fixes its fate.
        const final =
          status === TxStatus.FINALIZED ||
          (status === TxStatus.DROPPED && cannotLand(row.timestamp, row.endTime, now()))
        if (final) await writeAnchor(status)
      } else {
        if (demoted) {
          // Already inside a reorg episode: terminalize without opening a new one, so the bell
          // reports one failure for the episode, whether or not its grace window ran out first.
          await store.settleByHash(txHash, QueueStatus.FAILED, now(), epoch)
        } else {
          await store.demoteByTxHash(txHash, { terminal: "failed" })
        }
        summary.failed++
      }
      return
    }

    // The re-inclusion corrective needs a vouched success: an adapter without
    // executionResult can never flip a failed row back to SUCCESS.
    const canCorrectFailed = receipt.executionResult === TxExecutionResult.SUCCESS

    if (included) {
      if (row.status === "success") {
        if (status !== TxStatus.FINALIZED && hasBlockMoved(row, receipt)) {
          // moved blocks between checks: demote now, re-confirm at the new anchor next pass
          await store.demoteByTxHash(txHash)
          summary.demoted++
          return
        }
        await writeAnchor(status)
      } else {
        // demoted → re-included, failed → re-included (corrective), or confirmed while closed
        if (row.status === "failed" && !canCorrectFailed) return
        await writeAnchor(status)
        await store.settleByHash(txHash, QueueStatus.SUCCESS, now(), epoch)
        summary.reConfirmed++
      }
      return
    }

    if (status === TxStatus.PENDING) {
      // A confirmed row regressed to the mempool: demote, which starts its grace window. Failed
      // and demoted rows wait for inclusion, and a demoted one still waiting once its grace
      // window ends is overdue.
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
    // unknown status value: hold
  }

  /**
   * A settled operation whose transaction left the chain, or a failed one the chain now includes,
   * goes back to `sent`. A final one is marked so no later pass reads it.
   */
  async function reconcileOperation(
    store: ReorgOperationStore,
    op: OperationRecord,
    reopen: (op: OperationRecord) => Promise<boolean>,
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
      if (!(await reopen(op))) return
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
      // The vouching a payment's corrective needs: an included receipt that says SUCCESS.
      const included = status === TxStatus.FINALIZED || INCLUDED_TIERS.has(status)
      if (!included || receipt.executionResult !== TxExecutionResult.SUCCESS) return
      if (!(await store.apply(row.localId, { type: "revived" }))) return
      summary.reConfirmed++
      return
    }

    if (status === TxStatus.DROPPED) {
      // The node answers "dropped" for any hash it has not seen, and a replica may not have seen
      // a burn mined moments ago. Fail only if a look past the settle window still reads dropped.
      if (row.burnDroppedAt === undefined) {
        await store.apply(row.localId, { type: "burnDropped", at: now() })
        return
      }
      if (now() - row.burnDroppedAt < DROPPED_SETTLE_MS) return
    }

    // The transition refuses a released record; only a record it changed is counted.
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
