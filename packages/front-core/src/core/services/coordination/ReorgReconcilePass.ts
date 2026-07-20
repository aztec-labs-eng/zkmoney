// One-shot, re-runnable reconcile pass (R5): rewrites every non-finalized txHash-bearing
// record on the active network from its receipt, re-arms the live watch set, runs injected
// cold-start L1 re-checks (R15), then kicks a PXE sync (R8 — records first, balances after).
// Not hosted on PendingCoordinationLoop: the receipt walk has no TTL/retry/terminal-reason
// semantics and needs concurrency, so it uses the house semaphore pattern instead.

import { QueueStatus } from "@obsidion/sdk"
import type { L2TxTier, ReorgNodeLike, ReorgTxReceiptLike } from "../chain/receiptTypes"
import { getActiveNetworkId } from "../../activeNetworkId"
// type-only store imports: value imports here would close an import cycle through the
// services barrel (TransactionStorage → services index → coordination → this file)
import type { TransactionStorage } from "../../storages/TransactionStorage"
import type { WithdrawalStorage } from "../bridge/WithdrawalStorage"
import type { SIPADepositStore } from "../deposits/SIPADepositStore"
import type { TxRaceStorage } from "../transactions/TxRaceStorage"
import type { ConfirmationOutcome } from "../transactions/ConfirmationTracker"
import type { Transaction } from "src/types"

export type ReconcileTransactionStore = Pick<
  TransactionStorage,
  "getTransactions" | "demoteByTxHash" | "updateByTxHash" | "updateTransaction"
>
export type ReconcileWithdrawalStore = Pick<WithdrawalStorage, "load" | "list" | "demote">
export type ReconcileSipaStore = Pick<SIPADepositStore, "load" | "list" | "demote">
export type ReconcileRaceStore = Pick<TxRaceStorage, "load" | "list" | "reopen">

/** Watch-set surface the pass re-arms; satisfied by ConfirmationTracker. */
export interface ReconcileTrackerLike {
  track(txHash: string, anchor?: { blockNumber?: number; blockHash?: string }): void
}

export interface ReorgReconcileDeps {
  node: ReorgNodeLike
  tracker?: ReconcileTrackerLike
  /** Injected store surfaces; an omitted store's surface is skipped. */
  transactionStorage?: ReconcileTransactionStore
  withdrawalStorage?: ReconcileWithdrawalStore
  sipaDepositStore?: ReconcileSipaStore
  raceStorage?: ReconcileRaceStore
  /** Injected cold-start L1 re-checks (R15) — the pass only invokes what it's given. */
  l1Checks?: {
    rerunWithdrawalFinalization?: () => Promise<void>
    rerunSipaCheck?: () => Promise<void>
    rerunPaylinkClaims?: () => Promise<void>
  }
  /** R8: invoked once, after all record writes. */
  kickPxeSync?: () => Promise<void>
  /** Defaults to getActiveNetworkId(); records with a differing stamped networkId are skipped (R16). */
  networkId?: string
  concurrency?: number
  /** Per-record outcome hook for the notification producer (R10). */
  onOutcome?: (outcome: ConfirmationOutcome) => void
}

export interface ReorgReconcileSummary {
  checked: number
  demoted: number
  failed: number
  reConfirmed: number
  tracked: number
}

const INCLUDED_TIERS: ReadonlySet<string> = new Set(["proposed", "checkpointed", "proven"])
const DEFAULT_CONCURRENCY = 8

/** Same shape as TxLifecycleService's receipt limiter. */
function makeLimiter(maxConcurrent: number) {
  let active = 0
  const queue: Array<() => void> = []
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => queue.push(resolve))
    }
    active++
    try {
      return await fn()
    } finally {
      active--
      queue.shift()?.()
    }
  }
}

export async function runReorgReconcilePass(deps: ReorgReconcileDeps): Promise<ReorgReconcileSummary> {
  const summary: ReorgReconcileSummary = { checked: 0, demoted: 0, failed: 0, reConfirmed: 0, tracked: 0 }
  const networkId = deps.networkId ?? getActiveNetworkId()
  const isActiveNetwork = (recordNetworkId: string | undefined) =>
    recordNetworkId === undefined || networkId === undefined || recordNetworkId === networkId
  const limit = makeLimiter(deps.concurrency ?? DEFAULT_CONCURRENCY)

  const emit = (outcome: ConfirmationOutcome) => {
    try {
      deps.onOutcome?.(outcome)
    } catch (err) {
      console.warn("[ReorgReconcilePass] onOutcome threw:", err)
    }
  }

  // Throw → null: transient RPC failure leaves the record unchanged, never classifies as dropped.
  const fetchReceipt = async (txHash: string): Promise<ReorgTxReceiptLike | null> => {
    summary.checked++
    try {
      return await deps.node.getTxReceipt(txHash)
    } catch {
      return null
    }
  }

  const track = (txHash: string, anchor?: { blockNumber?: number; blockHash?: string }) => {
    if (!deps.tracker) return
    deps.tracker.track(txHash, anchor)
    summary.tracked++
  }

  const jobs: Promise<void>[] = []
  const push = (fn: () => Promise<void>) => {
    jobs.push(
      limit(fn).catch((err) => {
        console.warn("[ReorgReconcilePass] record reconcile failed:", err)
      }),
    )
  }

  // --- TransactionStorage rows: every txHash-bearing row across all kinds (R18), including
  // failed rows for the R11 re-inclusion corrective path. Race outcomes (CANCELLED/REPLACED)
  // are owned by the race-record walk below.
  const txStore = deps.transactionStorage
  if (txStore) {
    const rows = (await txStore.getTransactions()).filter(
      (tx) =>
        !!tx.txHash &&
        tx.tier !== "finalized" &&
        tx.detailedStatus !== QueueStatus.CANCELLED &&
        tx.detailedStatus !== QueueStatus.REPLACED &&
        isActiveNetwork(tx.networkId),
    )
    for (const row of rows) {
      push(() => reconcileTxRow(txStore, row))
    }
  }

  async function reconcileTxRow(store: ReconcileTransactionStore, row: Transaction): Promise<void> {
    const txHash = row.txHash
    const receipt = await fetchReceipt(txHash)
    if (!receipt) return
    const status = receipt.status
    const epoch = row.reorgEpoch

    const writeAnchor = async (tier: L2TxTier) => {
      const changed =
        row.tier !== tier ||
        (receipt.blockNumber !== undefined && row.blockNumber !== receipt.blockNumber) ||
        (receipt.blockHash !== undefined && row.blockHash !== receipt.blockHash)
      if (!changed) return
      const target = txHash.toLowerCase()
      await store.updateTransaction(
        (tx) => (tx.txHash ?? "").toLowerCase() === target,
        (tx) => {
          if (receipt.blockNumber !== undefined) tx.blockNumber = receipt.blockNumber
          if (receipt.blockHash !== undefined) tx.blockHash = receipt.blockHash
          tx.tier = tier
        },
      )
    }

    if (status === "dropped") {
      if (row.status !== "failed") {
        await store.demoteByTxHash(txHash, { terminal: "failed" })
        summary.failed++
        emit({ type: "failed", txHash })
      }
      return
    }

    if (status === "finalized") {
      if (row.status !== "success") {
        await store.updateByTxHash(txHash, QueueStatus.SUCCESS, Date.now(), epoch)
        summary.reConfirmed++
        emit({ type: "re-confirmed", txHash, hadAlerted: row.status === "failed" })
      }
      await writeAnchor("finalized")
      emit({ type: "finalized", txHash })
      return
    }

    if (INCLUDED_TIERS.has(status)) {
      const tier = status as L2TxTier
      const receiptAnchor = { blockNumber: receipt.blockNumber, blockHash: receipt.blockHash }
      if (row.status === "success") {
        if (
          row.blockNumber !== undefined &&
          receipt.blockNumber !== undefined &&
          receipt.blockNumber !== row.blockNumber
        ) {
          // moved blocks while closed: demote; the tracker re-confirms at the new anchor
          await store.demoteByTxHash(txHash)
          summary.demoted++
          emit({ type: "demoted", txHash })
          track(txHash)
          return
        }
        await writeAnchor(tier)
        track(txHash, receiptAnchor)
        return
      }
      // failed → re-included (R11 corrective) or pending → confirmed while closed
      await writeAnchor(tier)
      await store.updateByTxHash(txHash, QueueStatus.SUCCESS, Date.now(), epoch)
      summary.reConfirmed++
      emit({ type: "re-confirmed", txHash, hadAlerted: row.status === "failed" })
      track(txHash, receiptAnchor)
      return
    }

    if (status === "pending") {
      // A confirmed row regressed to the mempool: demote and hand to the tracker for grace
      // handling. Still-pending in-flight rows stay with TxLifecycleService (its epoch-less
      // SUCCESS write must not be fenced by a needless demote); failed rows wait for
      // inclusion (R11 corrects only on re-inclusion).
      if (row.status === "success") {
        await store.demoteByTxHash(txHash)
        summary.demoted++
        emit({ type: "demoted", txHash })
        track(txHash, { blockNumber: row.blockNumber, blockHash: row.blockHash })
      }
      return
    }
    // unknown status value: hold
  }

  // --- Withdrawals: post-mine phases re-verify the burn receipt (R14). Phase advancement
  // stays owned by WithdrawalTrackingService; the pass only demotes.
  const withdrawalStore = deps.withdrawalStorage
  if (withdrawalStore) {
    await withdrawalStore.load()
    const rows = withdrawalStore
      .list()
      .filter(
        (r) =>
          !!r.l2TxHash &&
          r.phase !== "done" &&
          r.phase !== "failed" &&
          r.phase !== "submitting" &&
          isActiveNetwork(r.networkId),
      )
    for (const row of rows) {
      push(async () => {
        const receipt = await fetchReceipt(row.l2TxHash as string)
        if (!receipt) return
        if (receipt.status === "dropped") {
          await withdrawalStore.demote(row.localId, { droppedBurn: true })
          summary.failed++
          emit({ type: "failed", txHash: row.l2TxHash as string })
        } else if (receipt.status === "pending") {
          await withdrawalStore.demote(row.localId)
          summary.demoted++
          emit({ type: "demoted", txHash: row.l2TxHash as string })
        }
      })
    }
  }

  // --- SIPA deposits: only the L2-derived `claimed` phase is receipt-checkable (R15).
  const sipaStore = deps.sipaDepositStore
  if (sipaStore) {
    await sipaStore.load()
    const rows = sipaStore
      .list()
      .filter((r) => r.phase === "claimed" && !!r.claimTxHash && isActiveNetwork(r.networkId))
    for (const row of rows) {
      push(async () => {
        const receipt = await fetchReceipt(row.claimTxHash as string)
        if (!receipt) return
        if (receipt.status === "dropped" || receipt.status === "pending") {
          await sipaStore.demote(row.sipaAddress, "pendingClaim")
          summary.demoted++
          emit({ type: "demoted", txHash: row.claimTxHash as string })
        }
      })
    }
  }

  // --- Race records (R17): a reorged mined-as-* resolution reopens; the lifecycle loop
  // re-resolves by the receipt-by-txHash rule. Race records carry no networkId.
  const raceStore = deps.raceStorage
  if (raceStore) {
    await raceStore.load()
    const rows = raceStore
      .list()
      .filter(
        (r) =>
          r.terminalState === "mined-as-original" || r.terminalState === "mined-as-replacement",
      )
    for (const row of rows) {
      const minedHash =
        row.terminalState === "mined-as-original" ? row.originalTxHash : row.replacementTxHash
      if (!minedHash) continue
      push(async () => {
        const receipt = await fetchReceipt(minedHash)
        if (!receipt) return
        if (receipt.status === "dropped" || receipt.status === "pending") {
          await raceStore.reopen(row.originalTxHash)
          summary.demoted++
        }
      })
    }
  }

  await Promise.all(jobs)

  // Cold-start L1 re-checks (R15) — after the receipt walk, before the sync kick.
  const checks = deps.l1Checks
  for (const check of [
    checks?.rerunWithdrawalFinalization,
    checks?.rerunSipaCheck,
    checks?.rerunPaylinkClaims,
  ]) {
    if (!check) continue
    try {
      await check()
    } catch (err) {
      console.warn("[ReorgReconcilePass] L1 re-check failed:", err)
    }
  }

  // R8: records are settled; now let note state catch up.
  try {
    await deps.kickPxeSync?.()
  } catch (err) {
    console.warn("[ReorgReconcilePass] PXE sync kick failed:", err)
  }

  return summary
}

/**
 * R19: a divergence deeper than the watcher's window degrades to the full pass.
 * Serialized with a trailing edge — a deep-reorg landing mid-pass queues exactly
 * one re-run.
 */
export function connectReconcileToWatcher(
  watcher: {
    subscribe(
      listener: (event: { type: "reorg"; divergence: number } | { type: "deep-reorg" }) => void,
    ): () => void
  },
  runPass: () => Promise<unknown>,
): () => void {
  let running = false
  let queued = false
  const run = async () => {
    if (running) {
      queued = true
      return
    }
    running = true
    try {
      do {
        queued = false
        await runPass().catch((err) => {
          console.warn("[ReorgReconcilePass] deep-reorg pass failed:", err)
        })
      } while (queued)
    } finally {
      running = false
    }
  }
  return watcher.subscribe((event) => {
    if (event.type === "deep-reorg") void run()
  })
}
