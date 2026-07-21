// One-shot, re-runnable reconcile pass (R5): rewrites every non-finalized txHash-bearing
// record on the active network from its receipt, re-arms the live watch set, runs injected
// cold-start L1 re-checks (R15), then kicks a PXE sync (R8 — records first, balances after).
// Not hosted on PendingCoordinationLoop: the receipt walk has no TTL/retry/terminal-reason
// semantics and needs concurrency, so it uses the house semaphore pattern instead.

import { QueueStatus } from "@obsidion/sdk"
import {
  INCLUDED_TIERS,
  type L2TxTier,
  type ReorgNodeLike,
  type ReorgTxReceiptLike,
} from "../chain/receiptTypes"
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
  track(
    txHash: string,
    anchor?: { blockNumber?: number; blockHash?: string },
    state?: { demoted?: boolean; reorgEpoch?: number },
  ): void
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

export async function runReorgReconcilePass(
  deps: ReorgReconcileDeps,
): Promise<ReorgReconcileSummary> {
  const summary: ReorgReconcileSummary = {
    checked: 0,
    demoted: 0,
    failed: 0,
    reConfirmed: 0,
    tracked: 0,
  }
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

  const track = (
    txHash: string,
    anchor?: { blockNumber?: number; blockHash?: string },
    state?: { demoted?: boolean; reorgEpoch?: number },
  ) => {
    if (!deps.tracker) return
    deps.tracker.track(txHash, anchor, state)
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
        const demoted = await store.demoteByTxHash(txHash, { terminal: "failed" })
        summary.failed++
        emit({ type: "failed", txHash, reorgEpoch: demoted.reorgEpoch })
      }
      return
    }

    // included-but-reverted is terminal-failed regardless of tier
    if (
      receipt.executionResult === "reverted" &&
      (status === "finalized" || INCLUDED_TIERS.has(status))
    ) {
      if (row.status !== "failed") {
        const demoted = await store.demoteByTxHash(txHash, { terminal: "failed" })
        summary.failed++
        emit({ type: "failed", txHash, reorgEpoch: demoted.reorgEpoch })
      }
      return
    }

    // R11 corrective needs a vouched success: an adapter without executionResult
    // can never flip a failed row back to SUCCESS.
    const canCorrectFailed = receipt.executionResult === "success"

    if (status === "finalized") {
      if (row.status !== "success") {
        if (row.status === "failed" && !canCorrectFailed) return
        await store.updateByTxHash(txHash, QueueStatus.SUCCESS, Date.now(), epoch)
        summary.reConfirmed++
        emit({
          type: "re-confirmed",
          txHash,
          hadAlerted: row.status === "failed",
          reorgEpoch: epoch,
        })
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
          const demoted = await store.demoteByTxHash(txHash)
          summary.demoted++
          emit({ type: "demoted", txHash })
          track(txHash, undefined, { demoted: true, reorgEpoch: demoted.reorgEpoch })
          return
        }
        await writeAnchor(tier)
        track(txHash, receiptAnchor)
        return
      }
      // failed → re-included (R11 corrective) or pending → confirmed while closed
      if (row.status === "failed" && !canCorrectFailed) return
      await writeAnchor(tier)
      await store.updateByTxHash(txHash, QueueStatus.SUCCESS, Date.now(), epoch)
      summary.reConfirmed++
      emit({ type: "re-confirmed", txHash, hadAlerted: row.status === "failed", reorgEpoch: epoch })
      track(txHash, receiptAnchor)
      return
    }

    if (status === "pending") {
      // A confirmed row regressed to the mempool: demote and hand to the tracker for grace
      // handling. Still-pending in-flight rows stay with TxLifecycleService (its epoch-less
      // SUCCESS write must not be fenced by a needless demote); failed rows wait for
      // inclusion (R11 corrects only on re-inclusion).
      if (row.status === "success") {
        const demoted = await store.demoteByTxHash(txHash)
        summary.demoted++
        emit({ type: "demoted", txHash })
        track(
          txHash,
          { blockNumber: row.blockNumber, blockHash: row.blockHash },
          { demoted: true, reorgEpoch: demoted.reorgEpoch },
        )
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
          const demoted = await withdrawalStore.demote(row.localId, { droppedBurn: true })
          summary.failed++
          emit({ type: "failed", txHash: row.l2TxHash as string, reorgEpoch: demoted.reorgEpoch })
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

export interface FreezeSweepDeps {
  transactionStorage?: Pick<TransactionStorage, "getTransactions" | "demoteByTxHash">
  withdrawalStorage?: Pick<WithdrawalStorage, "load" | "list" | "patch">
  networkId?: string
  onOutcome?: (outcome: ConfirmationOutcome) => void
}

export const GENERATION_FROZEN_ERROR = "Generation frozen — withdraw via exit flow"

/**
 * R20 cold-launch freeze sweep: terminal-fail every persisted non-terminal txHash row on the
 * frozen network and emit exit-required per row. No receipt fetches — the generation is dead;
 * funds leave via the exit flow, not a retry.
 */
export async function runFreezeSweep(deps: FreezeSweepDeps): Promise<{ swept: number }> {
  const networkId = deps.networkId ?? getActiveNetworkId()
  const isActiveNetwork = (recordNetworkId: string | undefined) =>
    recordNetworkId === undefined || networkId === undefined || recordNetworkId === networkId
  let swept = 0
  const emit = (txHash: string) => {
    try {
      deps.onOutcome?.({ type: "exit-required", txHash })
    } catch (err) {
      console.warn("[runFreezeSweep] onOutcome threw:", err)
    }
  }

  const txStore = deps.transactionStorage
  if (txStore) {
    const rows = (await txStore.getTransactions()).filter(
      (tx) =>
        !!tx.txHash &&
        tx.tier !== "finalized" &&
        tx.status !== "failed" &&
        tx.detailedStatus !== QueueStatus.CANCELLED &&
        tx.detailedStatus !== QueueStatus.REPLACED &&
        isActiveNetwork(tx.networkId),
    )
    for (const row of rows) {
      try {
        await txStore.demoteByTxHash(row.txHash, { terminal: "failed" })
        swept++
        emit(row.txHash)
      } catch (err) {
        console.warn("[runFreezeSweep] tx freeze demote failed:", err)
      }
    }
  }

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
          isActiveNetwork(r.networkId),
      )
    for (const row of rows) {
      try {
        // not a dropped burn: fail via patch, carrying the epoch past the stale-write fence
        await withdrawalStore.patch(row.localId, {
          phase: "failed",
          error: GENERATION_FROZEN_ERROR,
          reorgEpoch: row.reorgEpoch,
        })
        swept++
        emit(row.l2TxHash as string)
      } catch (err) {
        console.warn("[runFreezeSweep] withdrawal freeze failed:", err)
      }
    }
  }

  return { swept }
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
