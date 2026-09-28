// Receipt-driven reorg layer. One serialized pass rewrites every non-finalized txHash-bearing
// record on the active network from its receipt: demote on regression (with a grace-window alert
// debounce), quiet re-confirm on re-inclusion, terminal-fail on drop/revert, anchor + tier rewrite
// as the chain advances. The pass runs on demand (boot / foreground / manual) and on a fixed tick
// while started — the receipt is the source of truth, so reorgs need no separate detection channel.
// Side effects (withdrawal-finalization re-arm, PXE sync kick) run only on demand passes.
//
// With a chain anchor wired, a confirmed transaction row is regressed on L1's evidence, not the
// node's word: the row is bound to the archive its block was proven under, a regression claim is
// vetoed while L1 still holds that archive, re-proven under today's anchor when it does not, and
// demoted into the grace window only when the wallet can no longer prove the block against an
// archive that would have to contain it. Rows are retired from the walk only from L1's finalized
// state. Withdrawal and SIPA records keep the receipt-driven rules.

import { QueueStatus, TokenActionEnum } from "@obsidion/sdk"
import {
  hasBlockMoved,
  INCLUDED_TIERS,
  isRevertedInclusion,
  type ChainAnchorLike,
  type ReorgNodeLike,
  type ReorgTxReceiptLike,
} from "../chain/receiptTypes"
import type { BlockBinding, ChainPass } from "../chain/NodeChainMonitor"
import { getActiveNetworkId } from "../../activeNetworkId"
// type-only store imports: value imports here would close an import cycle through the
// services barrel (TransactionStorage → services index → coordination → this file)
import type { TransactionStorage } from "../../storages/TransactionStorage"
import type { WithdrawalStorage } from "../bridge/WithdrawalStorage"
import type { SIPADepositStore } from "../deposits/SIPADepositStore"
import type { Transaction } from "src/types"
import { makeLimiter } from "src/utils/makeLimiter"
import { TxExecutionResult, TxStatus } from "@aztec/stdlib/tx"

export type HeldReason = "no-evidence" | "read-failed" | "lagging" | "short-archive"

// `reorgEpoch` identifies the reorg episode the outcome belongs to (notification identity).
// `incoming` marks a payment this wallet received, so the alert speaks to the recipient.
export type ConfirmationOutcome = { txHash: string } & (
  | { type: "demoted" }
  | { type: "re-confirmed"; hadAlerted: boolean; reorgEpoch?: number }
  | { type: "failed"; reorgEpoch?: number; incoming?: true }
  | { type: "grace-expired"; reorgEpoch?: number; incoming?: true }
  | { type: "finalized" }
  | { type: "exit-required" }
  // The chain gate's verdicts on a regression claim, only with a chain anchor wired.
  | { type: "vetoed" }
  | { type: "held"; reason: HeldReason }
  | { type: "evidence-lost" }
)

export type ConfirmationListener = (outcome: ConfirmationOutcome) => void

export type ReorgTransactionStore = Pick<
  TransactionStorage,
  "getTransactions" | "demoteByTxHash" | "updateByTxHash" | "updateTransaction"
>
export type ReorgWithdrawalStore = Pick<WithdrawalStorage, "load" | "list" | "demote">
export type ReorgSipaStore = Pick<SIPADepositStore, "load" | "list" | "demote">

export interface ReorgMonitorDeps {
  node: ReorgNodeLike
  /** Injected store surfaces; an omitted store's surface is skipped. */
  transactionStorage?: ReorgTransactionStore
  withdrawalStorage?: ReorgWithdrawalStore
  sipaDepositStore?: ReorgSipaStore
  /** The chain gate for transaction rows; absent, the walk keeps the receipt-driven rules. */
  chainAnchor?: ChainAnchorLike
  /**
   * Names the node the bindings are made under. A binding proves a block, not the transaction the
   * node placed in it, so one recorded under another node is not evidence here: the row is unbound
   * until this node proves it again, and a retirement made under another node does not hold.
   */
  bindingScope?: string
  /** Cold-start re-arm of the withdrawal phase watcher. Runs on side-effect passes only. */
  rerunWithdrawalFinalization?: () => Promise<void>
  /** Invoked once after all record writes, on side-effect passes only. */
  kickPxeSync?: () => Promise<void>
  /** Probed at pass start; true skips the pass (the mount owns freeze latching + the sweep). */
  isFrozen?: () => Promise<boolean>
  /** Defaults to getActiveNetworkId(); records with a differing stamped networkId are skipped. */
  networkId?: string
  concurrency?: number
  pollIntervalMs?: number
  /** How long a demoted payment may stay un-re-included before the alert fires. */
  graceWindowMs?: number
  /** Per-record outcome hook; equivalent to subscribe(). */
  onOutcome?: ConfirmationListener
  /** Optional clock for tests; defaults to `Date.now`. */
  now?: () => number
}

export interface ReorgPassSummary {
  checked: number
  demoted: number
  failed: number
  reConfirmed: number
  vetoed: number
  held: number
  evidenceLost: number
  retired: number
}

const DEFAULT_CONCURRENCY = 8
const DEFAULT_POLL_INTERVAL_MS = 30_000
const DEFAULT_GRACE_WINDOW_MS = 90_000
/**
 * How long to wait before believing a "dropped" answer for a tx that is still being sent. Shorter
 * than the poll interval, so the very next poll is the one that decides: if the node still says
 * dropped then, the tx really was dropped. Far longer than the moment the check guards against,
 * which lasts only as long as one sendTx call.
 */
const DROPPED_SETTLE_MS = 10_000

/** Tiers at which a row's block is posted to L1 and can be bound to an archive. */
const BINDABLE_TIERS: ReadonlySet<TxStatus> = new Set([
  TxStatus.CHECKPOINTED,
  TxStatus.PROVEN,
  TxStatus.FINALIZED,
])

type Claim = "pending" | "dropped" | "moved" | "reverted"
type Verdict = "vetoed" | "evidence-lost" | "held" | "as-today"

/** The chain passes one walk takes, lazily and at most once each. */
class WalkPasses {
  private snapshot: Promise<ChainPass | undefined> | undefined
  private current: Promise<ChainPass | undefined> | undefined

  constructor(private readonly gate: ChainAnchorLike | undefined) {}

  get enabled(): boolean {
    return this.gate !== undefined
  }

  /** A fresh pass, for regression decisions; every claim in the walk shares it. */
  takeSnapshot(): Promise<ChainPass | undefined> {
    this.snapshot ??= this.gate!.takePass().catch(() => undefined)
    return this.snapshot
  }

  /** The cached pass if fresh, for ordinary binding; a snapshot already taken serves. */
  currentPass(): Promise<ChainPass | undefined> {
    this.current ??= this.snapshot ?? this.gate!.currentPass().catch(() => undefined)
    return this.current
  }
}

export class ReorgMonitor {
  private readonly deps: ReorgMonitorDeps
  private readonly pollIntervalMs: number
  private readonly graceWindowMs: number
  private readonly now: () => number

  private readonly listeners = new Set<ConfirmationListener>()
  /** txHash (lowercase) → alert debounce for a demoted payment. In-memory: a restart re-seeds it. */
  private readonly grace = new Map<string, { deadline: number; alerted: boolean }>()
  /** Rows whose regression claim was vetoed and not yet reconciled: the outcome fires once. */
  private readonly vetoed = new Set<string>()
  /** Rows held on a failed read since their last decided verdict: the outcome fires once. */
  private readonly heldOnFailure = new Set<string>()
  /** Rows whose record L1 finalized with another archive: proven again on their next included receipt. */
  private readonly staleRecords = new Set<string>()
  private lastFinalityTakenAt: number | undefined

  private intervalHandle: ReturnType<typeof setInterval> | null = null
  private frozen = false
  private passRunning = false
  private passQueued = false
  private queuedSideEffects = false
  private disposed = false
  private inFlight: Promise<unknown> | undefined

  constructor(deps: ReorgMonitorDeps) {
    this.deps = deps
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.graceWindowMs = deps.graceWindowMs ?? DEFAULT_GRACE_WINDOW_MS
    this.now = deps.now ?? Date.now
    if (deps.onOutcome) this.listeners.add(deps.onOutcome)
  }

  subscribe(listener: ConfirmationListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The row's binding when this node made it. */
  private binding(row: Transaction): BlockBinding | undefined {
    const record = row.checkpoint
    return record && record.node === this.deps.bindingScope ? record : undefined
  }

  start(): void {
    if (this.disposed || this.intervalHandle) return
    this.intervalHandle = setInterval(() => this.requestPass(), this.pollIntervalMs)
  }

  stop(): void {
    if (!this.intervalHandle) return
    clearInterval(this.intervalHandle)
    this.intervalHandle = null
  }

  /** Freeze stand-down: no more passes. The freeze sweep (mount-owned) handles the persisted rows. */
  setFrozen(frozen: boolean): void {
    this.frozen = frozen
    if (frozen) this.stop()
  }

  /**
   * Fire-and-forget pass trigger with a trailing edge: a trigger landing mid-pass queues exactly
   * one re-run instead of interleaving receipt walks. Side-effect requests survive coalescing.
   */
  requestPass(opts: { sideEffects?: boolean } = {}): void {
    if (this.disposed) return
    if (this.passRunning) {
      this.passQueued = true
      this.queuedSideEffects ||= opts.sideEffects ?? false
      return
    }
    this.inFlight = (async () => {
      this.passRunning = true
      let sideEffects = opts.sideEffects ?? false
      try {
        do {
          this.passQueued = false
          await this.doRunPass(sideEffects).catch((err) => {
            console.warn("[ReorgMonitor] pass failed:", err)
          })
          sideEffects = this.queuedSideEffects
          this.queuedSideEffects = false
        } while (this.passQueued && !this.disposed)
      } finally {
        this.passRunning = false
      }
    })()
  }

  /** One awaited pass; test-facing. Concurrent callers coalesce onto requestPass instead. */
  async runPass(opts: { sideEffects?: boolean } = {}): Promise<ReorgPassSummary | null> {
    if (this.disposed) return null
    if (this.passRunning) {
      this.requestPass(opts)
      return null
    }
    this.passRunning = true
    const pass = this.doRunPass(opts.sideEffects ?? false).finally(() => {
      this.passRunning = false
    })
    this.inFlight = pass.catch(() => {})
    return pass
  }

  /**
   * Terminal: no more passes, the queued trailing pass is dropped, an in-flight pass finishes its
   * row walk without its end-of-pass side effects. Resolves once nothing is in flight.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    this.stop()
    this.passQueued = false
    this.queuedSideEffects = false
    await this.inFlight
  }

  private emit(outcome: ConfirmationOutcome): void {
    for (const listener of this.listeners) {
      try {
        listener(outcome)
      } catch (err) {
        console.warn("[ReorgMonitor] listener threw:", err)
      }
    }
  }

  private async doRunPass(sideEffects: boolean): Promise<ReorgPassSummary | null> {
    if (this.frozen) return null
    if (this.deps.isFrozen && (await this.deps.isFrozen().catch(() => this.frozen))) return null

    const summary: ReorgPassSummary = {
      checked: 0,
      demoted: 0,
      failed: 0,
      reConfirmed: 0,
      vetoed: 0,
      held: 0,
      evidenceLost: 0,
      retired: 0,
    }
    const networkId = this.deps.networkId ?? getActiveNetworkId()
    // Ownership is positive: once the active network is known, an unstamped legacy record is
    // never reconciled — a node that has never seen its hash reads it as dropped and would
    // terminal-fail real history from another network.
    const isActiveNetwork = (recordNetworkId: string | undefined) =>
      networkId === undefined || recordNetworkId === networkId
    const limit = makeLimiter(this.deps.concurrency ?? DEFAULT_CONCURRENCY)

    // Throw → null: transient RPC failure leaves the record unchanged, never classifies as dropped.
    const fetchReceipt = async (txHash: string): Promise<ReorgTxReceiptLike | null> => {
      summary.checked++
      try {
        const receipt = await this.deps.node.getTxReceipt(txHash)
        // A receipt that lands after the disposal decides nothing.
        return this.disposed ? null : receipt
      } catch {
        return null
      }
    }

    const jobs: Promise<void>[] = []
    const push = (fn: () => Promise<void>) => {
      jobs.push(
        limit(fn).catch((err) => {
          console.warn("[ReorgMonitor] record reconcile failed:", err)
        }),
      )
    }

    // --- TransactionStorage rows: every txHash-bearing row across all kinds, including
    // failed rows for the re-inclusion corrective path. CANCELLED rows were aborted before
    // submit and carry no receipt to reconcile. A row the wallet retired from L1's finalized
    // state under this node is out for good, gate or not; without the gate, a node-finalized tier
    // retires as well.
    const txStore = this.deps.transactionStorage
    if (txStore) {
      const gate = this.deps.chainAnchor
      const passes = new WalkPasses(gate)
      let rows = (await txStore.getTransactions()).filter(
        (tx) =>
          !!tx.txHash &&
          !(tx.finalizedByWallet && this.binding(tx)) &&
          (gate ? true : tx.tier !== TxStatus.FINALIZED) &&
          tx.detailedStatus !== QueueStatus.CANCELLED &&
          isActiveNetwork(tx.networkId),
      )
      if (gate) rows = await this.retire(txStore, rows, gate, summary)
      for (const row of rows) {
        push(() => this.reconcileTxRow(txStore, row, fetchReceipt, summary, passes))
      }
    }

    // --- Secondary stores share one shape: a tx hash whose receipt regressing undoes the phase
    // it advanced. `gone` covers dropped AND included-but-reverted — either way the tx's effect
    // is definitively not on chain. Only the undo differs per store.
    const checkRegression = (txHash: string, undo: (gone: boolean) => Promise<void>) =>
      push(async () => {
        const receipt = await fetchReceipt(txHash)
        if (!receipt) return
        const gone = receipt.status === TxStatus.DROPPED || isRevertedInclusion(receipt)
        if ((gone || receipt.status === TxStatus.PENDING) && !this.disposed) {
          await undo(gone)
        }
      })

    // Withdrawals: post-mine phases re-verify the burn receipt. Phase advancement stays owned by
    // WithdrawalTrackingService; the pass only demotes. A dropped burn is the terminal exception.
    const withdrawalStore = this.deps.withdrawalStorage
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
        checkRegression(row.l2TxHash as string, async (gone) => {
          if (gone) {
            const demoted = await withdrawalStore.demote(row.localId, { droppedBurn: true })
            summary.failed++
            this.emit({
              type: "failed",
              txHash: row.l2TxHash as string,
              reorgEpoch: demoted.reorgEpoch,
            })
          } else {
            await withdrawalStore.demote(row.localId)
            summary.demoted++
            this.emit({ type: "demoted", txHash: row.l2TxHash as string })
          }
        })
      }
    }

    // SIPA deposits: only the L2-derived `claimed` phase is receipt-checkable.
    const sipaStore = this.deps.sipaDepositStore
    if (sipaStore) {
      await sipaStore.load()
      const rows = sipaStore
        .list()
        .filter((r) => r.phase === "claimed" && !!r.claimTxHash && isActiveNetwork(r.networkId))
      for (const row of rows) {
        checkRegression(row.claimTxHash as string, async () => {
          await sipaStore.demote(row.sipaAddress, "pendingClaim")
          summary.demoted++
          this.emit({ type: "demoted", txHash: row.claimTxHash as string })
        })
      }
    }

    await Promise.all(jobs)

    // A disposed monitor must not re-arm the withdrawal tracker or kick the PXE.
    if (this.disposed) return summary

    if (sideEffects && this.deps.rerunWithdrawalFinalization) {
      try {
        await this.deps.rerunWithdrawalFinalization()
      } catch (err) {
        console.warn("[ReorgMonitor] withdrawal re-check failed:", err)
      }
    }

    if (this.disposed) return summary

    // Records are settled; now let note state catch up.
    if (sideEffects) {
      try {
        await this.deps.kickPxeSync?.()
      } catch (err) {
        console.warn("[ReorgMonitor] PXE sync kick failed:", err)
      }
    }

    return summary
  }

  /**
   * Retire bound rows whose archive L1's finalized state still holds, at or below its proven
   * checkpoint. One sweep per finality observation; a row whose read fails waits for the next one.
   */
  private async retire(
    store: ReorgTransactionStore,
    rows: Transaction[],
    gate: ChainAnchorLike,
    summary: ReorgPassSummary,
  ): Promise<Transaction[]> {
    const observation = await gate.finality().catch(() => undefined)
    if (!observation || observation.takenAt === this.lastFinalityTakenAt) return rows
    const retired = new Set<string>()
    for (const row of rows) {
      const record = this.binding(row)
      // Only a confirmed row leaves the walk: a demoted one with a record is still reconciled.
      if (!record || row.status !== "success" || record.number > observation.provenCheckpoint)
        continue
      const key = row.txHash.toLowerCase()
      try {
        const archive = await observation.archiveAt(record.number)
        if (this.disposed) break
        if (archive !== record.archive) {
          // Finalized with another archive: the record is kept as the evidence it was, and the
          // block is proven again on its next included receipt.
          this.staleRecords.add(key)
          continue
        }
        await store.updateTransaction(
          (tx) => (tx.txHash ?? "").toLowerCase() === key && tx.status === "success",
          (tx) => {
            tx.finalizedByWallet = true
          },
        )
        retired.add(key)
        summary.retired++
      } catch {
        // Next observation.
      }
    }
    this.lastFinalityTakenAt = observation.takenAt
    return rows.filter((row) => !retired.has(row.txHash.toLowerCase()))
  }

  private async reconcileTxRow(
    store: ReorgTransactionStore,
    row: Transaction,
    fetchReceipt: (txHash: string) => Promise<ReorgTxReceiptLike | null>,
    summary: ReorgPassSummary,
    passes: WalkPasses,
  ): Promise<void> {
    const txHash = row.txHash
    const key = txHash.toLowerCase()
    const epoch = row.reorgEpoch
    const incoming =
      "action" in row && row.action === TokenActionEnum.RECEIVE ? { incoming: true as const } : {}
    const gated = passes.enabled
    // Demoted by the reorg layer: pending with a bumped epoch. A restart loses the in-memory
    // debounce, so a demoted row found without one gets a fresh window, unless the gate persisted
    // its deadline with the demotion.
    const demoted = row.status === "pending" && (epoch ?? 0) > 0
    if (demoted && !this.grace.has(key)) {
      const deadline =
        gated && row.lostEvidence ? row.lostEvidence.deadline : this.now() + this.graceWindowMs
      this.grace.set(key, { deadline, alerted: false })
    }

    const receipt = await fetchReceipt(txHash)
    if (!receipt || this.disposed) return
    const status = receipt.status
    const matches = (tx: Transaction) => (tx.txHash ?? "").toLowerCase() === key
    const block =
      row.blockNumber !== undefined && row.blockHash
        ? { number: row.blockNumber, hash: row.blockHash }
        : undefined

    const persistRecord = async (record: BlockBinding) => {
      if (this.disposed) return
      this.staleRecords.delete(key)
      await store.updateTransaction(matches, (tx) => {
        tx.checkpoint = { ...record, node: this.deps.bindingScope }
        // A fresh proof is no retirement: one made under another node's binding is void.
        tx.finalizedByWallet = undefined
      })
    }
    // At the block's own checkpoint while the node holds that world state, else under the anchor. A
    // failed read at the own checkpoint that the anchor cannot make up for stays a failed read.
    const bindNow = async (pass: ChainPass, at: { number: number; hash: string }) => {
      let failure: unknown
      try {
        const own = await pass.bindAtOwnCheckpoint(at)
        if (own) return own
      } catch (err) {
        failure = err
      }
      const fallback = await pass.bindUnderAnchor(at)
      if (fallback || failure === undefined) return fallback
      throw failure
    }

    const writeAnchor = async (tier: TxStatus) => {
      if (this.disposed) return
      const moved =
        (receipt.blockNumber !== undefined && row.blockNumber !== receipt.blockNumber) ||
        (receipt.blockHash !== undefined && row.blockHash !== receipt.blockHash)
      if (row.tier !== tier || moved) {
        await store.updateTransaction(matches, (tx) => {
          if (receipt.blockNumber !== undefined) tx.blockNumber = receipt.blockNumber
          if (receipt.blockHash !== undefined) tx.blockHash = receipt.blockHash
          tx.tier = tier
          // A record proves one block: a row moved to another is proven again.
          if (moved) {
            tx.checkpoint = undefined
            tx.finalizedByWallet = undefined
          }
        })
      }
      // Ordinary binding: once the block is posted to L1, prove it under an archive L1 committed.
      if (
        gated &&
        (!this.binding(row) || moved || this.staleRecords.has(key)) &&
        BINDABLE_TIERS.has(tier) &&
        receipt.blockNumber !== undefined &&
        receipt.blockHash !== undefined
      ) {
        const pass = await passes.currentPass()
        if (!pass || this.disposed) return
        try {
          const record = await bindNow(pass, {
            number: receipt.blockNumber,
            hash: receipt.blockHash,
          })
          if (record) await persistRecord(record)
        } catch {
          // Retried on a later pass.
        }
      }
    }

    const hold = (reason: HeldReason): Verdict => {
      summary.held++
      if (reason !== "read-failed") {
        this.emit({ type: "held", txHash, reason })
      } else if (!this.heldOnFailure.has(key)) {
        this.heldOnFailure.add(key)
        this.emit({ type: "held", txHash, reason })
      }
      return "held"
    }
    const veto = (): Verdict => {
      this.heldOnFailure.delete(key)
      if (!this.vetoed.has(key)) {
        this.vetoed.add(key)
        summary.vetoed++
        this.emit({ type: "vetoed", txHash })
      }
      return "vetoed"
    }

    /**
     * The chain gate on a regression claim against a confirmed row. A bound row is decided by L1's
     * archive and the wallet's own proofs, whatever the receipt says. An unbound row keeps the
     * receipt rules, except that a pending or dropped claim is held while the node is behind or has
     * not reached the block, and a row the node itself reported finalized is held until it is bound.
     */
    const verdict = async (claim: Claim): Promise<Verdict> => {
      if (!gated) return "as-today"
      const pass = await passes.takeSnapshot()
      if (!pass) return hold("no-evidence")
      let record = this.binding(row)
      if (!record && block) {
        try {
          record = await bindNow(pass, block)
          if (record) await persistRecord(record)
        } catch {
          return hold("read-failed")
        }
      }
      if (!record) {
        if (row.tier === TxStatus.FINALIZED) {
          // A row the node itself finalized regresses on no honest chain: without evidence it
          // waits, unless an archive that would have to contain its block was verified without it.
          if (block && (block.number <= pass.anchor.lastLeaf || pass.anchor.atPendingTip)) {
            this.heldOnFailure.delete(key)
            return "evidence-lost"
          }
          return hold("no-evidence")
        }
        const unreached = block !== undefined && block.number > pass.nodeProposedBlock
        if ((pass.laggingRaw || unreached) && (claim === "pending" || claim === "dropped")) {
          return hold("lagging")
        }
        this.heldOnFailure.delete(key)
        return "as-today"
      }
      try {
        if ((await pass.archiveAt(record.number)) === record.archive) return veto()
        // The archive the block was proven under is gone: the record is evidence no more, not
        // evidence of removal. Prove the block again, at its own checkpoint or under today's anchor.
        if (!block) return hold("read-failed")
        const rebound = await bindNow(pass, block)
        if (rebound) {
          await persistRecord(rebound)
          return veto()
        }
        // Absence is decisive only against an archive that would have to contain the block.
        if (block.number <= pass.anchor.lastLeaf || pass.anchor.atPendingTip) {
          this.heldOnFailure.delete(key)
          return "evidence-lost"
        }
        return hold("short-archive")
      } catch {
        return hold("read-failed")
      }
    }

    const evidenceLost = async () => {
      await store.demoteByTxHash(txHash, {
        lostEvidence: { deadline: this.now() + this.graceWindowMs },
      })
      summary.evidenceLost++
      this.grace.set(key, { deadline: this.now() + this.graceWindowMs, alerted: false })
      this.vetoed.delete(key)
      this.emit({ type: "evidence-lost", txHash })
    }

    /** True when the gate settled the claim; false when the receipt rules apply. */
    const gateDecided = async (claim: Claim): Promise<boolean> => {
      const v = await verdict(claim)
      if (this.disposed) return true
      if (v === "evidence-lost") await evidenceLost()
      return v !== "as-today"
    }

    if (status === TxStatus.DROPPED || isRevertedInclusion(receipt)) {
      if (row.status !== "failed") {
        if (row.status === "success") {
          if (
            (await gateDecided(status === TxStatus.DROPPED ? "dropped" : "reverted")) ||
            this.disposed
          )
            return
        }
        if (status === TxStatus.DROPPED && row.status === "pending" && !demoted) {
          // A pending row gets its hash a moment before the node receives the tx, and the node
          // answers "dropped" for any hash it has not seen. So the first dropped answer for a
          // pending row may only mean the send has not landed yet. Record when we first saw it
          // and check again on a later pass; fail the row only if it still reads dropped then. If
          // the node includes the tx in the meantime, the included branch above clears the entry.
          const entry = this.grace.get(key)
          if (!entry) {
            this.grace.set(key, { deadline: this.now() + DROPPED_SETTLE_MS, alerted: false })
            return
          }
          if (this.now() < entry.deadline) return
        }
        if (demoted) {
          // A demotion the wallet could not disprove keeps its persisted window: the node's
          // "dropped" fails the row only once that deadline has passed.
          if (gated && row.lostEvidence && this.now() < row.lostEvidence.deadline) return
          // Already inside a reorg episode: terminalize without opening a new one, so the
          // failure alert shares the episode's epoch and dedupes against a grace-expired alert.
          await store.updateByTxHash(txHash, QueueStatus.FAILED, this.now(), epoch)
          summary.failed++
          this.grace.delete(key)
          this.vetoed.delete(key)
          this.emit({ type: "failed", txHash, reorgEpoch: epoch, ...incoming })
        } else {
          const result = await store.demoteByTxHash(txHash, { terminal: "failed" })
          summary.failed++
          this.grace.delete(key)
          this.vetoed.delete(key)
          this.emit({ type: "failed", txHash, reorgEpoch: result.reorgEpoch, ...incoming })
        }
      }
      return
    }

    // The re-inclusion corrective needs a vouched success: an adapter without
    // executionResult can never flip a failed row back to SUCCESS.
    const canCorrectFailed = receipt.executionResult === TxExecutionResult.SUCCESS

    if (status === TxStatus.FINALIZED || INCLUDED_TIERS.has(status)) {
      if (row.status === "success") {
        // Under the gate a finalized receipt at another block is a claim like any other.
        if ((gated || status !== TxStatus.FINALIZED) && hasBlockMoved(row, receipt)) {
          if ((await gateDecided("moved")) || this.disposed) return
          // moved blocks between checks: demote now, re-confirm at the new anchor next pass
          await store.demoteByTxHash(txHash)
          summary.demoted++
          this.grace.set(key, { deadline: this.now() + this.graceWindowMs, alerted: false })
          this.emit({ type: "demoted", txHash })
          return
        }
        // An included receipt at the recorded block reconciles a vetoed claim.
        this.vetoed.delete(key)
        this.heldOnFailure.delete(key)
        await writeAnchor(status)
      } else {
        // demoted → re-included, failed → re-included (corrective), or confirmed while closed
        if (row.status === "failed" && !canCorrectFailed) return
        const hadAlerted = row.status === "failed" || (this.grace.get(key)?.alerted ?? false)
        await writeAnchor(status)
        if (this.disposed) return
        await store.updateByTxHash(txHash, QueueStatus.SUCCESS, this.now(), epoch)
        summary.reConfirmed++
        this.grace.delete(key)
        this.emit({ type: "re-confirmed", txHash, hadAlerted, reorgEpoch: epoch })
      }
      // With the gate the row stays in the walk until the wallet retires it, so the tier's first
      // arrival is the one outcome.
      if (status === TxStatus.FINALIZED && row.tier !== TxStatus.FINALIZED) {
        this.emit({ type: "finalized", txHash })
      }
      return
    }

    if (status === TxStatus.PENDING) {
      // A confirmed row regressed to the mempool: demote and start the grace window.
      // Still-pending in-flight rows stay with TxLifecycleService (its epoch-less SUCCESS
      // write must not be fenced by a needless demote); failed rows wait for inclusion.
      if (row.status === "success") {
        if ((await gateDecided("pending")) || this.disposed) return
        await store.demoteByTxHash(txHash)
        summary.demoted++
        this.grace.set(key, { deadline: this.now() + this.graceWindowMs, alerted: false })
        this.vetoed.delete(key)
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
}

export interface FreezeSweepDeps {
  transactionStorage?: Pick<TransactionStorage, "getTransactions" | "demoteByTxHash">
  withdrawalStorage?: Pick<WithdrawalStorage, "load" | "list" | "patch">
  networkId?: string
  onOutcome?: (outcome: ConfirmationOutcome) => void
}

export const GENERATION_FROZEN_ERROR = "Generation frozen — withdraw via exit flow"

/**
 * Cold-launch freeze sweep: terminal-fail every persisted non-terminal txHash row on the
 * frozen network and emit exit-required per row. No receipt fetches — the generation is dead;
 * funds leave via the exit flow, not a retry. A row finalized by the node or retired by the
 * wallet from L1's finalized state is left alone.
 */
export async function runFreezeSweep(deps: FreezeSweepDeps): Promise<{ swept: number }> {
  const networkId = deps.networkId ?? getActiveNetworkId()
  // Positive ownership, as in the reconcile pass: unstamped legacy rows (pre-dating the
  // networkId stamp) are spared — sweeping them would rewrite finalized history as failed.
  const isActiveNetwork = (recordNetworkId: string | undefined) =>
    networkId === undefined || recordNetworkId === networkId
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
        tx.tier !== TxStatus.FINALIZED &&
        !tx.finalizedByWallet &&
        tx.status !== "failed" &&
        tx.detailedStatus !== QueueStatus.CANCELLED &&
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
