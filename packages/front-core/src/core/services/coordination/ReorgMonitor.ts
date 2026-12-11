// Receipt-driven reorg layer. One serialized pass rewrites every non-finalized txHash-bearing
// record on the active network from its receipt: demote on regression (with a grace-window alert
// debounce), quiet re-confirm on re-inclusion, terminal-fail on drop/revert, anchor + tier rewrite
// as the chain advances. The session's reorg task (engine/runtime/reorg.ts) runs the passes — the
// receipt is the source of truth, so reorgs need no separate detection channel.

import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import { QueueStatus, TokenActionEnum } from "@obsidion/sdk"
import {
  hasBlockMoved,
  INCLUDED_TIERS,
  isRevertedInclusion,
  type ReorgNodeLike,
  type ReorgTxReceiptLike,
} from "../chain/receiptTypes"
import { loadRecords, timeKey } from "../../../engine/store/persistentStore"
// type-only store imports: value imports here would close an import cycle through the
// services barrel (a store → services index → coordination → this file). `activity` reaches no
// services module.
import { PENDING, unfinalizedBefore, type Transfers } from "../../../engine/transfers/transfers"
import type { Withdrawals } from "../../../engine/withdrawals/withdrawals"
import type { Operations } from "../../../engine/operations/operations"
import type { OperationRecord } from "../../../engine/operations/operationTransition"
import type { WithdrawalRecord } from "../bridge/types"
import type { Transaction } from "../../../types"
import { stampedOn } from "../../../types/networkStamp"
import { makeLimiter } from "../../../utils/makeLimiter"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { MAX_TX_LIFETIME } from "@aztec-labs/constants"

// `reorgEpoch` identifies the reorg episode the outcome belongs to (notification identity).
// `incoming` marks a payment this wallet received, so the alert speaks to the recipient.
// `source: "withdrawal"` marks a withdrawal record's burn; its record reports the failure and the corrective says so.
export type ConfirmationOutcome = { txHash: string } & (
  | { type: "demoted" }
  | { type: "re-confirmed"; hadAlerted: boolean; reorgEpoch?: number; source?: "withdrawal" }
  | { type: "failed"; reorgEpoch?: number; incoming?: true; source?: "withdrawal" }
  | { type: "grace-expired"; reorgEpoch?: number; incoming?: true }
  | { type: "finalized" }
)

export type ConfirmationListener = (outcome: ConfirmationOutcome) => void

export type ReorgTransactionStore = Pick<
  Transfers,
  "where" | "anchorByHash" | "demoteByTxHash" | "settleByHash"
>
export type ReorgWithdrawalStore = Pick<Withdrawals, "all" | "apply">
export type ReorgOperationStore = Pick<Operations, "view" | "apply">

/** What a pass reads the chain through. */
export interface ReorgChain {
  node: ReorgNodeLike
  /** Only records stamped with it are checked: a node that never saw a hash reads it as dropped. */
  networkId: string
}

export interface ReorgMonitorDeps {
  /** Injected store surfaces; an omitted store's surface is skipped. */
  transactionStorage?: ReorgTransactionStore
  withdrawalStorage?: ReorgWithdrawalStore
  /**
   * This device's operations: a reorg of one's transaction reopens it, and `resolveSent` then
   * settles or fails it again. A resumable one is skipped: its owner's Task ends it. No alert
   * speaks for them: the bell shows the operation.
   */
  operationStorage?: ReorgOperationStore
  concurrency?: number
  /** How long a demoted payment may stay un-re-included before the alert fires. */
  graceWindowMs?: number
  onOutcome?: ConfirmationListener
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
const DEFAULT_GRACE_WINDOW_MS = 90_000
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

/**
 * Whether a failed transaction that reads dropped can no longer be included: the settle window has
 * passed since its lifetime from `startedAt` ended and since it failed at `failedAt`, so a replica
 * trailing by blocks has seen a landing just before the deadline.
 */
const cannotLand = (startedAt: number, failedAt: number | undefined, now: number) =>
  now >= Math.max(startedAt + REORG_MARGIN_MS, failedAt ?? 0) + DROPPED_SETTLE_MS

export class ReorgMonitor {
  private readonly deps: ReorgMonitorDeps
  private readonly graceWindowMs: number
  private readonly now: () => number

  /** txHash (lowercase) → alert debounce for a demoted payment. In-memory: a restart re-seeds a fresh window. */
  private readonly grace = new Map<string, { deadline: number; alerted: boolean }>()

  /** The last older row and operation a pass read, where the next one resumes; none starts over. */
  private rowsAfter: Transaction | undefined
  private opsAfter: OperationRecord | undefined

  constructor(deps: ReorgMonitorDeps) {
    this.deps = deps
    this.graceWindowMs = deps.graceWindowMs ?? DEFAULT_GRACE_WINDOW_MS
    this.now = deps.now
  }

  private emit(outcome: ConfirmationOutcome): void {
    bestEffortSync("invariant", () => this.deps.onOutcome?.(outcome), undefined)
  }

  /** One pass; its caller runs one at a time. */
  async runPass({ node, networkId }: ReorgChain): Promise<ReorgPassSummary> {
    const summary: ReorgPassSummary = { checked: 0, demoted: 0, failed: 0, reConfirmed: 0 }
    const limit = makeLimiter(this.deps.concurrency ?? DEFAULT_CONCURRENCY)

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
    const txStore = this.deps.transactionStorage
    if (txStore) {
      const since = this.now() - REORG_MARGIN_MS
      const [recent, pending, older] = await Promise.all([
        loadRecords(txStore.where("time", { after: timeKey(since) })),
        loadRecords(txStore.where("pending", PENDING)),
        loadRecords(
          txStore.where(
            "unfinalized",
            unfinalizedBefore(networkId, since, REORG_BACKLOG, this.rowsAfter),
          ),
        ),
      ])
      this.rowsAfter = older.length === REORG_BACKLOG ? older[older.length - 1] : undefined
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
        push(() => this.reconcileTxRow(txStore, txRows, fetchReceipt, summary))
      }
    }

    const opStore = this.deps.operationStorage
    if (opStore) {
      const since = this.now() - REORG_MARGIN_MS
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
      // Resumes by order, so the last one read may have left the list since.
      const after = this.opsAfter
      const from = after
        ? Math.max(
            0,
            backlog.findIndex((r) => byEnd(r, after) > 0),
          )
        : 0
      const older = backlog.slice(from, from + REORG_BACKLOG)
      this.opsAfter = older.length === REORG_BACKLOG ? older[older.length - 1] : undefined
      for (const op of [...recent, ...older]) {
        push(() => this.reconcileOperation(opStore, op, fetchReceipt, summary))
      }
    }

    // Withdrawals: post-mine phases re-verify the burn receipt, and a dropped-burn failure stays
    // in the walk so its burn showing up revives it. Phase advancement stays owned by the
    // withdrawal tracker.
    const withdrawalStore = this.deps.withdrawalStorage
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
        push(() => this.reconcileWithdrawal(withdrawalStore, row, fetchReceipt, summary))
      }
    }

    await Promise.all(jobs)
    return summary
  }

  private async reconcileTxRow(
    store: ReorgTransactionStore,
    rows: readonly Transaction[],
    fetchReceipt: (txHash: string) => Promise<ReorgTxReceiptLike | null>,
    summary: ReorgPassSummary,
  ): Promise<void> {
    const txHash = rows[0].txHash
    const key = txHash.toLowerCase()
    // Demoted by the reorg layer: pending with a bumped epoch. A restart loses the in-memory
    // debounce, so a demoted row found without one gets a fresh window.
    const isDemoted = (row: Transaction) => row.status === "pending" && (row.reorgEpoch ?? 0) > 0
    if (rows.some(isDemoted) && !this.grace.has(key)) {
      this.grace.set(key, { deadline: this.now() + this.graceWindowMs, alerted: false })
    }

    const receipt = await fetchReceipt(txHash)
    if (!receipt) return
    const status = receipt.status
    // Rows filed in different passes can disagree. The row the receipt moves stands for the
    // transaction: one not yet successful when the chain includes it, a successful one otherwise.
    const included =
      !isRevertedInclusion(receipt) && (status === TxStatus.FINALIZED || INCLUDED_TIERS.has(status))
    const row = rows.find((r) => (r.status === "success") !== included) ?? rows[0]
    const epoch = row.reorgEpoch
    const incoming =
      "action" in row && row.action === TokenActionEnum.RECEIVE ? { incoming: true as const } : {}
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
          (status === TxStatus.DROPPED && cannotLand(row.timestamp, row.endTime, this.now()))
        if (final) await writeAnchor(status)
      } else {
        if (demoted) {
          // Already inside a reorg episode: terminalize without opening a new one, so the
          // failure alert shares the episode's epoch and dedupes against a grace-expired alert.
          await store.settleByHash(txHash, QueueStatus.FAILED, this.now(), epoch)
          summary.failed++
          this.grace.delete(key)
          this.emit({ type: "failed", txHash, reorgEpoch: epoch, ...incoming })
        } else {
          const result = await store.demoteByTxHash(txHash, { terminal: "failed" })
          summary.failed++
          this.grace.delete(key)
          this.emit({ type: "failed", txHash, reorgEpoch: result.reorgEpoch, ...incoming })
        }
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
          this.grace.set(key, { deadline: this.now() + this.graceWindowMs, alerted: false })
          this.emit({ type: "demoted", txHash })
          return
        }
        await writeAnchor(status)
      } else {
        // demoted → re-included, failed → re-included (corrective), or confirmed while closed
        if (row.status === "failed" && !canCorrectFailed) return
        const hadAlerted = row.status === "failed" || (this.grace.get(key)?.alerted ?? false)
        await writeAnchor(status)
        await store.settleByHash(txHash, QueueStatus.SUCCESS, this.now(), epoch)
        summary.reConfirmed++
        this.grace.delete(key)
        this.emit({ type: "re-confirmed", txHash, hadAlerted, reorgEpoch: epoch })
      }
      if (status === TxStatus.FINALIZED) this.emit({ type: "finalized", txHash })
      return
    }

    if (status === TxStatus.PENDING) {
      // A confirmed row regressed to the mempool: demote and start the grace window. Failed rows
      // wait for inclusion.
      if (row.status === "success") {
        await store.demoteByTxHash(txHash)
        summary.demoted++
        this.grace.set(key, { deadline: this.now() + this.graceWindowMs, alerted: false })
        this.emit({ type: "demoted", txHash })
        return
      }
      if (demoted) {
        const entry = this.grace.get(key)
        if (entry && !entry.alerted && this.now() >= entry.deadline) {
          entry.alerted = true
          this.emit({ type: "grace-expired", txHash, reorgEpoch: epoch, ...incoming })
        }
      }
      return
    }
    // unknown status value: hold
  }

  /**
   * A settled operation whose transaction left the chain, or a failed one the chain now includes,
   * goes back to `sent`. A final one is marked so no later pass reads it.
   */
  private async reconcileOperation(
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
          (status === TxStatus.DROPPED && cannotLand(op.startedAt, op.endedAt, this.now()))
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

  private async reconcileWithdrawal(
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
      // The failure's epoch, so the corrective pairs with the alert it answers.
      this.emit({
        type: "re-confirmed",
        txHash,
        hadAlerted: true,
        reorgEpoch: row.reorgEpoch,
        source: "withdrawal",
      })
      return
    }

    if (status === TxStatus.DROPPED) {
      // The node answers "dropped" for any hash it has not seen, and a replica may not have seen
      // a burn mined moments ago. Fail only if a look past the settle window still reads dropped.
      if (row.burnDroppedAt === undefined) {
        await store.apply(row.localId, { type: "burnDropped", at: this.now() })
        return
      }
      if (this.now() - row.burnDroppedAt < DROPPED_SETTLE_MS) return
    }

    // The transition refuses a released record; only a record it changed is reported.
    if (status === TxStatus.DROPPED || isRevertedInclusion(receipt)) {
      const failed = await store.apply(row.localId, { type: "demoted", droppedBurn: true })
      if (!failed) return
      summary.failed++
      this.emit({ type: "failed", txHash, reorgEpoch: failed.reorgEpoch, source: "withdrawal" })
    } else if (status === TxStatus.PENDING) {
      if (!(await store.apply(row.localId, { type: "demoted" }))) return
      summary.demoted++
      this.emit({ type: "demoted", txHash })
    } else if (row.burnDroppedAt !== undefined) {
      await store.apply(row.localId, { type: "burnDropped", at: undefined })
    }
  }
}
