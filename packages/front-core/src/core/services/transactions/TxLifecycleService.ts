import {
  PaylinkActionEnum,
  QueueStatus,
  TokenActionEnum,
  TransactionProgress,
  type IPendingTxStore,
  type PendingTxRecord,
  type ReplacementLegKind,
  type TerminalStateEvent,
  type TxRaceErrorReason,
  type TxRaceTerminalState,
  type TxRaceTransitionalSignal,
} from "@obsidion/sdk"
import { provingProgress, ProvingStage } from "@obsidion/proving-progress"
import { EventEmitter } from "eventemitter3"
import {
  type TokenInTxService,
  type Transaction,
  type PaylinkAction,
  type Action,
  type TransactionStatus,
  FaucetActionEnum,
} from "../../../types"
import { TransactionTracker, QUEUE_UPDATE_EVENT, type TransactionQueueItem } from "./index"
import { TransactionStorage } from "../../storages/TransactionStorage"
import { TxRaceStorage, type TxRaceRecord } from "./TxRaceStorage"
import type {
  CoordinationLoopRegistration,
  CoordinationStateAggregate,
} from "./types"
import { WithdrawalStorage } from "../bridge/WithdrawalStorage"
import type { WithdrawalRecord } from "../bridge/types"
import type { WithdrawalCancelReason } from "../bridge/types"

/**
 * U5: storage class that owns a queueId. Used by the cross-store cancel
 * router to dispatch `cancelPreSubmitByQueueId` to the correct store. The
 * `"withdrawal"` route patches `WithdrawalStorage`; everything else
 * (`"transaction"`) goes to `TransactionStorage` (covers send + paylink rows).
 */
export type RowSource = "transaction" | "withdrawal"
import {
  DEFAULT_DUPLICATE_NULLIFIER_MATCHER,
  type DuplicateNullifierMatcher as ErrorShapeMatcher,
} from "./error-shapes"

/**
 * `getTxReceipt` is the ONLY node API the lifecycle service touches. We model
 * it as a tiny structural type so tests can substitute a stub without pulling
 * an Aztec node mock through; production wires `createAztecNodeClient(...)`
 * here when the service is instantiated by `app/_layout.tsx`.
 */
export interface TxReceiptLike {
  isMined(): boolean
  isPending(): boolean
  isDropped(): boolean
  hasExecutionSucceeded(): boolean
}

export interface NodeLike {
  getTxReceipt(txHash: string): Promise<TxReceiptLike>
}

/**
 * Shape of the proven replacement tx that `startRace` submits. The wallet's
 * `proveCancel` / `proveSpeedUp` returns a `ProvenTx`; we model only the bits
 * we touch here so tests can stub it.
 */
export interface ProvenReplacementTx {
  /** Submit the proven tx with `{ wait: NO_WAIT }`. Promise resolves on accept. */
  send(opts: { wait: typeof NO_WAIT_SENTINEL }): Promise<unknown>
}

/**
 * Re-exported sentinel that callers use as `provenReplacementTx.send({ wait: NO_WAIT })`.
 * We don't pull `@aztec/aztec.js/contracts` directly because front-core does
 * not own that dep in test mode — production wiring passes the real `NO_WAIT`.
 */
export const NO_WAIT_SENTINEL = Object.freeze({ type: "no-wait" })

/**
 * Predicate to classify a `provenReplacementTx.send` rejection. The duplicate-
 * nullifier shape is captured by U17 against a real PXE; for this unit we
 * accept a configurable matcher fn so the test suite can inject any shape it
 * wants.
 */
/**
 * Re-exported from `./error-shapes` for backward compatibility — the canonical
 * declaration lives in `error-shapes.ts` so U17/U18 captures pin in one place.
 */
export type DuplicateNullifierMatcher = ErrorShapeMatcher

/**
 * Subscriber event surface — single emitter for in-flight tx status changes,
 * race terminal-state events, and expired-record terminalizations. Subscribers
 * filter on `type`.
 */
export type TxLifecycleEvent =
  | { type: "race-terminal"; originalTxHash: string; record: TxRaceRecord }
  | {
      type: "race-transitional"
      originalTxHash: string
      signal: TxRaceTransitionalSignal
    }
  | { type: "race-status-change"; originalTxHash: string; record: TxRaceRecord }
  | { type: "pending-resolved"; txHash: string; outcome: "success" | "dropped" | "reverted" }
  | { type: "pending-expired"; txHash: string }

export type TxLifecycleListener = (event: TxLifecycleEvent) => void

export interface TxLifecycleServiceOptions {
  pendingTxStore: IPendingTxStore
  raceStorage: TxRaceStorage
  node: NodeLike
  /**
   * Optional matcher for duplicate-nullifier `send` rejections. Defaults to
   * a string-search heuristic; the production wire-up swaps it for a real
   * Aztec error-shape match.
   */
  duplicateNullifierMatcher?: DuplicateNullifierMatcher
  /**
   * Override for unit tests — defaults to `setInterval` / `clearInterval`.
   * Production should not pass these.
   */
  scheduler?: {
    setInterval: (cb: () => void, ms: number) => unknown
    clearInterval: (handle: unknown) => void
  }
  /** Optional clock for tests; defaults to `Date.now`. */
  now?: () => number
}

const POLL_INTERVAL_MS = 1_000
const SLOW_TICK_THRESHOLD_MS = 750
const SLOW_TICK_WARN_INTERVAL_MS = 60_000
const RACE_DEADLINE_MS = 90_000
const RACE_BACKOFF_5MIN_MS = 5 * 60 * 1000
const RPC_ERROR_TRIGGER_MS = 30_000
const EXPIRY_SWEEP_INTERVAL_MS = 60_000
const RECEIPT_CONCURRENCY_LIMIT = 8

/**
 * Tiny semaphore for capping the number of concurrent `getTxReceipt` calls
 * inside a single polling tick. Hand-rolled to avoid pulling `p-limit`.
 */
function makeLimiter(maxConcurrent: number) {
  let active = 0
  const queue: Array<() => void> = []
  function release() {
    active--
    const next = queue.shift()
    if (next) next()
  }
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => queue.push(resolve))
    }
    active++
    try {
      return await fn()
    } finally {
      release()
    }
  }
}

/**
 * TxLifecycleService — formerly TransactionService. Owns every in-flight tx's
 * lifecycle: the existing UI tx history facade (queue manager + transaction
 * storage rows) AND the new Cancel / Speed Up race surface introduced in U7.
 *
 * Single-writer model:
 * - SOLE writer of `pendingTxStore.remove` for the post-submit lifecycle. The
 *   wallet's `sendTx` catch-path undo is the only documented exception.
 * - Only **polling-driven** writer of `TransactionStorage` terminal status.
 *   Eager `completeTransaction` calls from send-screen hooks coexist; both
 *   paths are idempotent. The monotonicity guard on
 *   `TransactionStorage.updateTransactionCompletion` keeps a hook's CANCELLED
 *   write from being clobbered by a stale polling-loop SUCCESS.
 *
 * Polling model:
 * - 1Hz `setInterval` walks `{ TxRaceStorage.list() } ∪ { pendingTxStore.list() }`
 *   keyed by `originalTxHash`. Entries appearing in both storages are
 *   classified as a race; entries with only a pending record use the
 *   pending-only branch with a stale-tick race-creation guard before
 *   terminalizing.
 * - Per-tick `getTxReceipt` concurrency capped at 8 via a semaphore.
 * - Slow-tick `console.warn` once per 60s if a tick takes > 750ms.
 *
 * Listener model:
 * - `pendingTxStore.onUpdated` is attached **synchronously inside `get(...)`
 *   before the constructor returns** so post-singleton wallet writes fire
 *   the listener. Pre-listener-attach writes are picked up by `resumeAll()`.
 *
 * Cleanup model:
 * - `expireAndTerminalize(txHash)` runs on three triggers (60s sweep, AppState
 *   'active', per-tick observation past `expiresAtMs`). Concurrent triggers
 *   are deduped via `activeExpirations` (process-local Set, JS-single-threaded
 *   = atomic).
 *
 * For the existing `TransactionService` surface (recordTransaction,
 * completeTransaction, getTransactions, ...), the public method signatures
 * are preserved verbatim so downstream callers compile unchanged.
 */
export class TxLifecycleService {
  private static instance: TxLifecycleService | null = null

  // Bootstrap-error string thrown by `WithdrawalStorage.get()` (no-args)
  // when the singleton has not been initialized. Sourced verbatim from
  // `WithdrawalStorage.ts:97-105`. The narrow catch in `resolveRowSource`
  // matches against this constant so a future legitimate storage error
  // doesn't get silently swallowed.
  private static readonly WITHDRAWAL_STORAGE_BOOTSTRAP_ERROR =
    "First call to WithdrawalStorage.get() requires a storage adapter"

  // ── Existing TransactionService state ────────────────────────────────────
  private serviceSubscriptions = new Map<
    string,
    {
      service: EventEmitter
      handler: (stage: string, progress: number, txHash?: string) => void
    }
  >()

  // ── Race-tracking state ──────────────────────────────────────────────────
  private pendingTxStore: IPendingTxStore | null = null
  private raceStorage: TxRaceStorage | null = null
  private node: NodeLike | null = null
  private duplicateNullifierMatcher: DuplicateNullifierMatcher =
    DEFAULT_DUPLICATE_NULLIFIER_MATCHER
  private scheduler: NonNullable<TxLifecycleServiceOptions["scheduler"]> = {
    setInterval: (cb, ms) =>
      (globalThis as unknown as { setInterval: typeof setInterval }).setInterval(
        cb,
        ms,
      ),
    clearInterval: (handle) =>
      (globalThis as unknown as { clearInterval: typeof clearInterval }).clearInterval(
        handle as ReturnType<typeof setInterval>,
      ),
  }
  private now: () => number = Date.now

  private listeners = new Set<TxLifecycleListener>()
  private pollIntervalHandle: unknown = null
  private expirySweepHandle: unknown = null
  private pendingStoreUnsubscribe: (() => void) | null = null

  /** Per-hash backoff bookkeeping for the 90s / 5min cadence drops. */
  private slowedToFiveSec = new Set<string>()
  private slowedToThirtySec = new Set<string>()

  /** RPC error first-seen timestamps for the 30s rpc-issue exposure. */
  private rpcErrorSince = new Map<string, number>()

  /** activeExpirations dedupe (Codex round-5 BLOCKER #3). */
  private activeExpirations = new Set<string>()

  /** activeProbes dedupe for resumeAll. */
  private activeProbes = new Set<string>()

  /**
   * In-memory "race in preparation" claim set.
   *
   * Closes the ~12-15s window between the user tapping Cancel/Speed-Up and
   * `startRace` actually persisting the `TxRaceRecord`. During the prove
   * window the persistent race record does NOT exist yet, so both the
   * pending-only polling branch (`handlePendingOnly`) and the activity
   * row's `.then` SUCCESS write (`usePaymentFlow`) would happily land a
   * SUCCESS pill if the original tx happens to mine first. The race
   * classifier later overrides via `writeTerminalToTransactionStorage`,
   * but the user has already seen a flicker.
   *
   * Mechanism: cancel callers (and any future speed-up / auto-retry
   * caller — the SDK primitive is intentionally kept exercised) call
   * `claimRaceInPrep(originalTxHash)` BEFORE the prove starts and
   * `releaseRaceInPrep(originalTxHash)` on early-bail paths. The two
   * SUCCESS writers consult `isRaceInPrep(...)` alongside their existing
   * `raceStorage.get(...)` check. Once `startRace` creates the persisted
   * record, the existing check supersedes — the in-memory claim becomes
   * redundant but is left in place until the hook's release call (or the
   * service is restarted, which clears it anyway).
   *
   * Lowercased to match the rest of the lifecycle's hash normalization.
   */
  private racesInPrep = new Set<string>()

  /** A monotonically-increasing tick counter (used for cadence backoff). */
  private tickCount = 0
  private lastSlowWarnAt = 0

  /** Ticking guard so overlapping ticks don't compound. */
  private tickInFlight = false

  // ── U1 (async-send synth-row + bridge) ───────────────────────────────────
  // Operation-id ↔ queue-id correlation. `subscribeToProvingProgress` reads
  // these maps from inside the `provingProgress.on('stage-start')` handler to
  // route a stage event to the matching synth row. Single-flight on send
  // bounds the maps to ~1 entry at a time; entries are removed in
  // `cancelPreSubmitByQueueId` and `completeTransaction`.
  private operationToQueueId = new Map<string, string>()
  private queueIdToOperationId = new Map<string, string>()

  // ── U5 (cross-store cancel router) ───────────────────────────────────────
  // Authoritative mapping from queueId to the storage class that owns the
  // row. Populated by every pre-submit synth-row writer (`recordPreSubmitSendRow`,
  // `recordPreSubmitPaylinkRow`, `recordPreSubmitWithdrawRow`); consulted by
  // `cancelPreSubmitByQueueId` to route a cancel to the correct store.
  // On registry miss (cold launch / replay), `resolveRowSource` falls back
  // to a persisted-row probe against `WithdrawalStorage` rather than parsing
  // the queueId — the queueId's `wdraw_*` prefix is a debug-readable
  // breadcrumb only, never load-bearing for routing. Long-running sessions
  // free entries on terminalization to bound growth.
  private rowSourceRegistry = new Map<string, RowSource>()

  /** Idempotency guard so the bridge listener wires exactly once. */
  private provingProgressBridgeWired = false
  /** Teardown handles for the bridge listeners (test-only `stop()`). */
  private bridgeTeardowns: Array<() => void> = []

  /**
   * Read-only registry of pending-coordination loops joined by
   * `getCoordinationState(txHash)`. Lifecycle does not mutate loop
   * records or own their oracles — keep the surface read-only to avoid
   * recreating the god-service shape the loops were extracted to escape.
   */
  private registeredCoordinationLoops = new Map<
    string,
    CoordinationLoopRegistration
  >()

  private constructor() {}

  // ─────────────────────────────────────────────────────────────────────────
  // Singleton accessors
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Backward-compat singleton accessor — the one used by every existing
   * `TransactionService.getInstance()` caller. Returns the same instance as
   * `get()` but does NOT install race-tracking dependencies. Code that needs
   * the race surface must call `get(opts)` once at boot before reading via
   * `getInstance()`.
   */
  static getInstance(): TxLifecycleService {
    if (!TxLifecycleService.instance) {
      TxLifecycleService.instance = new TxLifecycleService()
    }
    return TxLifecycleService.instance
  }

  /**
   * Race-aware accessor. First call MUST pass `{ pendingTxStore, raceStorage,
   * node }`; subsequent calls return the same instance and ignore options
   * (matches `WithdrawalTrackingService` pattern). Attaches the
   * `pendingTxStore.onUpdated` listener synchronously BEFORE returning so
   * any wallet-side writes after this point fire the listener (Plan line 1078).
   */
  static get(options?: TxLifecycleServiceOptions): TxLifecycleService {
    if (!TxLifecycleService.instance) {
      TxLifecycleService.instance = new TxLifecycleService()
    }
    if (options && !TxLifecycleService.instance.pendingTxStore) {
      TxLifecycleService.instance.attach(options)
    }
    return TxLifecycleService.instance
  }

  /**
   * Test-only reset. Stops timers, clears listeners, and detaches the
   * pending-store subscription so the next `get(...)` rebinds cleanly.
   */
  static reset(): void {
    const inst = TxLifecycleService.instance
    if (inst) {
      try {
        inst.stop()
      } finally {
        TxLifecycleService.instance = null
      }
    }
  }

  private attach(options: TxLifecycleServiceOptions): void {
    this.pendingTxStore = options.pendingTxStore
    this.raceStorage = options.raceStorage
    this.node = options.node
    if (options.duplicateNullifierMatcher) {
      this.duplicateNullifierMatcher = options.duplicateNullifierMatcher
    }
    if (options.scheduler) this.scheduler = options.scheduler
    if (options.now) this.now = options.now

    // CRITICAL: attach onUpdated synchronously BEFORE we return so any
    // wallet-side `pendingTxStore.create` between this point and the first
    // `resumeAll()` walk fires the listener. Records that landed BEFORE
    // this attachment (boot races) are caught by `resumeAll()`'s walk.
    this.pendingStoreUnsubscribe = this.pendingTxStore.onUpdated((txHash) => {
      // The listener fires on every `create`/`patch`/`remove`; we use it to
      // ensure the unified polling loop is running. The actual classification
      // happens on the next tick.
      this.ensurePollingStarted()
      // Touch the hash so a debugger / test can observe the wakeup.
      void txHash
    })

    this.ensurePollingStarted()
    this.ensureExpirySweepStarted()
    // U1 (round-4 MUST-FIX 3): wire the proving-progress bridge in full-account
    // mode. Test-account boot calls `subscribeToProvingProgress()` directly
    // because it skips `attach()` (no encrypted-store). The method is idempotent.
    this.subscribeToProvingProgress()
  }

  // ─────────────────────────────────────────────────────────────────────────
  // EXISTING TransactionService surface — preserved verbatim
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Create a queue entry for any transaction type. Returns the queue ID.
   */
  async createQueueEntry(description: string, estimatedDuration: number = 120000): Promise<string> {
    const queueManager = TransactionTracker.getInstance()
    return await queueManager.addToQueue(description, estimatedDuration)
  }

  /**
   * Start tracking a transaction operation with optional service event subscription.
   */
  async startTrackingTx(
    operationType: Action,
    estimatedDuration: number = 240000,
    service: EventEmitter,
  ): Promise<string> {
    const descriptions = {
      [TokenActionEnum.SEND]: "Sending Token",
      [TokenActionEnum.RECEIVE]: "Receiving Token",
      [FaucetActionEnum.FAUCET]: "Receiving from Faucet",
      [PaylinkActionEnum.PAY]: "Creating Paylink",
      [PaylinkActionEnum.CLAIM]: "Claiming Paylink",
      [PaylinkActionEnum.CLAIM_BACK]: "Refunding Paylink",
      [PaylinkActionEnum.REFUNDED]: "Refunded Paylink",
      [PaylinkActionEnum.CLAIMED]: "Claimed Paylink",
    }

    const description = descriptions[operationType as keyof typeof descriptions] as string
    const queueId = await this.createQueueEntry(description, estimatedDuration)

    if (service) {
      this.autoSubscribeToService(service, queueId)
    }

    return queueId
  }

  private autoSubscribeToService(service: EventEmitter, queueId: string) {
    const queueManager = TransactionTracker.getInstance()
    const statusHandler = (stage: string, progress: number, txHash?: string) => {
      // Race-aware FAILED suppression: when the wallet's send pipeline rejects
      // because the cancel/speedup leg won and the original got dropped from
      // the mempool, `ServiceBase.emitFailed(init.txHash)` fires FAILED with
      // the original tx hash. Writing FAILED to the synth row here would
      // immediately flicker the activity row to "failed" before
      // `handleRace`'s next tick lands the proper CANCELLED / REPLACED /
      // SUCCESS terminal. Defer the write while a race is still in flight —
      // the lifecycle's terminal write will land within one poll tick.
      if (
        stage === QueueStatus.FAILED &&
        txHash &&
        this.raceStorage
      ) {
        const race = this.raceStorage.get(txHash)
        if (race && !race.terminalState) {
          console.log(
            "[TxLifecycleService] suppressing FAILED status — active race in progress",
            { queueId, txHash, kind: race.kind, raceStatus: race.status },
          )
          return
        }
      }
      queueManager.updateStatus(queueId, stage as QueueStatus, progress, undefined, txHash)
    }
    service.on("status", statusHandler)
    this.serviceSubscriptions.set(queueId, { service, handler: statusHandler })
  }

  recordTransaction(
    queueId: string,
    txHash: string,
    actionType: Action,
    params: {
      token?: TokenInTxService
      recipient?: string
      payToEmailSecret?: string
      obsidionAccountAddress?: string
      partialAddress?: string
      tokenAddress?: string
      paylink?: string
      status?: QueueStatus
      hasUnknownAmount?: boolean
      /**
       * Direct vs email-bound paylink discriminator. REQUIRED when
       * `actionType` is a paylink action; ignored for token/faucet actions.
       * Omitting it on a paylink write throws — silently defaulting would
       * write a row with the wrong flavor that the read-time projection
       * cannot recover (the heuristic only fires when `flavor` is missing).
       */
      flavor?: "direct" | "email" | "zk"
    } = {},
  ): void {
    const {
      token,
      recipient,
      payToEmailSecret,
      obsidionAccountAddress,
      partialAddress,
      tokenAddress,
      paylink,
      status,
      hasUnknownAmount,
      flavor,
    } = params

    try {
      if (this.isTokenAction(actionType)) {
        if (!token) {
          throw new Error("Token is required for token transactions")
        }
        TransactionStorage.get().addTokenTransaction(
          actionType as TokenActionEnum,
          token,
          status as TransactionStatus,
          txHash,
          recipient,
          queueId,
          hasUnknownAmount,
        )
        this.updateTransactionHash(queueId, txHash)
        return
      }

      if (this.isFaucetAction(actionType)) {
        if (!token) {
          throw new Error("Token is required for faucet transactions")
        }
        TransactionStorage.get().addFaucetTransaction(
          token,
          status as TransactionStatus,
          txHash as string,
          queueId,
        )
        this.updateTransactionHash(queueId, txHash)
        return
      }

      if (this.isPaylinkAction(actionType)) {
        if (!txHash) {
          throw new Error("txHash is required for paylink transactions")
        }
        if (flavor !== "direct" && flavor !== "email" && flavor !== "zk") {
          throw new Error(
            "flavor ('direct' | 'email' | 'zk') is required for paylink transactions",
          )
        }
        TransactionStorage.get().createPaylinkTransaction(
          queueId,
          txHash,
          actionType as PaylinkAction,
          flavor,
          token,
          recipient,
          payToEmailSecret,
          obsidionAccountAddress,
          partialAddress,
          tokenAddress,
          paylink,
        )
        this.updateTransactionHash(queueId, txHash)
        return
      }
    } catch (error) {
      console.error(`Error recording transaction: ${error}`)
    }

    this.updateTransactionHash(queueId, txHash, "Unknown action type")
  }

  private isTokenAction(action: Action): boolean {
    return action === TokenActionEnum.SEND || action === TokenActionEnum.RECEIVE
  }

  private isFaucetAction(action: Action): boolean {
    return action === FaucetActionEnum.FAUCET
  }

  private isPaylinkAction(action: Action): boolean {
    return (
      action === PaylinkActionEnum.PAY ||
      action === PaylinkActionEnum.CLAIM ||
      action === PaylinkActionEnum.CLAIM_BACK ||
      action === PaylinkActionEnum.REFUNDED ||
      action === PaylinkActionEnum.CLAIMED
    )
  }

  updateTransactionHash(queueId: string, txHash: string, error?: string): void {
    const queueManager = TransactionTracker.getInstance()

    queueManager.updateStatus(
      queueId,
      QueueStatus.MINING,
      TransactionProgress.MINING,
      error,
      txHash,
    )

    const queueItem = queueManager.getQueue().find((item) => item.id === queueId)
    if (queueItem) {
      TransactionStorage.get().updateActiveTransactionsFromQueue([queueItem])
    }
  }

  /**
   * Complete a transaction (success / failure / cancelled / replaced). The
   * widened `status` parameter accepts the new `CANCELLED`/`REPLACED` values
   * (U7 widening on `TransactionStorage.updateTransactionCompletion`); callers
   * that only know the old SUCCESS/FAILED tri-state continue to compile.
   */
  completeTransaction(
    queueId: string,
    status: QueueStatus,
    txHash?: string,
    error?: string,
  ): void {
    const queueManager = TransactionTracker.getInstance()

    let queueStatus: QueueStatus
    let progress: number
    if (status === QueueStatus.SUCCESS) {
      queueStatus = QueueStatus.SUCCESS
      progress = TransactionProgress.SUCCESS
    } else if (status === QueueStatus.CANCELLED) {
      queueStatus = QueueStatus.CANCELLED
      progress = TransactionProgress.FAILED
    } else if (status === QueueStatus.REPLACED) {
      queueStatus = QueueStatus.REPLACED
      progress = TransactionProgress.SUCCESS
    } else {
      queueStatus = QueueStatus.FAILED
      progress = TransactionProgress.FAILED
    }

    queueManager.updateStatus(queueId, queueStatus, progress, error, txHash)

    const completionTime = Date.now()
    TransactionStorage.get().updateTransactionCompletion(
      queueId,
      queueStatus as
        | QueueStatus.SUCCESS
        | QueueStatus.FAILED
        | QueueStatus.CANCELLED
        | QueueStatus.REPLACED,
      completionTime,
    )

    const subscription = this.serviceSubscriptions.get(queueId)
    if (subscription) {
      subscription.service.off("status", subscription.handler)
      this.serviceSubscriptions.delete(queueId)
    }

    // U1: drop the op-id ↔ queue-id mapping so the bridge stops routing late
    // stage events to a now-terminal row.
    this.clearOperationMapping(queueId)
    // U5 (Codex round-1 SHOULD-FIX): also free the row-source registry entry.
    // Long sessions creating many SUCCESS / FAILED rows would otherwise leak
    // entries indefinitely, allowing stale routing of a future reused queueId.
    this.unregisterRowSource(queueId)
  }

  updateTransactionProgress(
    queueId: string,
    status: QueueStatus,
    progress: number,
    txHash?: string,
  ): void {
    const queueManager = TransactionTracker.getInstance()
    queueManager.updateStatus(queueId, status, progress, undefined, txHash)
    const queueItem = queueManager.getQueue().find((item) => item.id === queueId)
    if (queueItem) {
      TransactionStorage.get().updateActiveTransactionsFromQueue([queueItem])
    }
  }

  async getTransactions(): Promise<Transaction[]> {
    return TransactionStorage.get().getTransactions()
  }

  async getActiveTransactions(): Promise<Transaction[]> {
    const transactions = await this.getTransactions()
    return transactions.filter((tx) => tx.status === QueueStatus.PENDING)
  }

  // ==========================================================================
  // Coordination-loop registry
  // ==========================================================================

  /**
   * Register a coordination loop's read-only `getRecordByTxHash` accessor.
   * Last-writer-wins on `id` so remount-driven re-registration is safe.
   */
  registerCoordinationLoop(registration: CoordinationLoopRegistration): void {
    this.registeredCoordinationLoops.set(registration.id, registration)
  }

  unregisterCoordinationLoop(id: string): void {
    this.registeredCoordinationLoops.delete(id)
  }

  /**
   * Join across registered loops for `txHash`. Returns `{}` when none are
   * registered. Only loop-managed records are joined here; `PendingTxStore`
   * and `TxRaceStorage` are owned directly and can be folded in when a
   * consumer needs them.
   */
  getCoordinationState(txHash: string): CoordinationStateAggregate {
    const result: CoordinationStateAggregate = {}
    for (const [id, registration] of this.registeredCoordinationLoops) {
      result[id] = registration.getRecordByTxHash(txHash)
    }
    return result
  }

  clearTransactions(): void {
    TransactionStorage.get().clearTransactions()
  }

  /**
   * C4 (cancel-tx review): single fan-in for terminal `TransactionStorage`
   * writes from the lifecycle service. Maps a race terminal state +
   * replacement kind to the appropriate `QueueStatus`, then writes by
   * `txHash`. Errors are logged + swallowed so a storage-layer failure does
   * not derail the lifecycle loop.
   *
   * Writes are best-effort — the row may not yet exist (e.g. cold-launch
   * reconciliation before the row is hydrated); `updateByTxHash` returns
   * `false` in that case and we just move on. R20 retries will eventually
   * see the row.
   */
  private async writeTerminalToTransactionStorage(args: {
    txHash: string
    terminalState: TxRaceTerminalState
    kind: ReplacementLegKind
  }): Promise<void> {
    const status = mapTerminalToQueueStatus(args.terminalState, args.kind)
    if (status === undefined) return
    try {
      const result = await TransactionStorage.get().updateByTxHash(args.txHash, status)
      // U5 / Codex round-2 SHOULD-FIX: free op-id maps + row-source registry on
      // race-terminal writes, mirroring the cleanup in `completeTransaction`.
      // Without this, a long session with many race-terminal writes leaks
      // these maps indefinitely.
      if (result.queueId !== undefined) {
        this.clearOperationMapping(result.queueId)
        this.unregisterRowSource(result.queueId)
      }
    } catch (err) {
      console.warn(
        `[TxLifecycleService] writeTerminalToTransactionStorage failed for ${args.txHash}:`,
        err,
      )
    }
  }

  /**
   * C4: write the terminal-status writeback for a pending-only resolution
   * (no race involved). Original tx receipt observed mined / dropped / reverted.
   */
  private async writePendingResolvedToTransactionStorage(
    txHash: string,
    outcome: "success" | "reverted" | "dropped",
  ): Promise<void> {
    const status =
      outcome === "success" ? QueueStatus.SUCCESS : QueueStatus.FAILED
    try {
      const result = await TransactionStorage.get().updateByTxHash(txHash, status)
      // U5 / Codex round-2 SHOULD-FIX: free op-id maps + row-source registry
      // on the pending-only terminal write. This is the dominant SUCCESS path
      // for paylink-create rows after the eager `completeTransaction` was
      // dropped — without this cleanup, every successful paylink-create would
      // leak an entry in operationToQueueId / rowSourceRegistry.
      if (result.queueId !== undefined) {
        this.clearOperationMapping(result.queueId)
        this.unregisterRowSource(result.queueId)
      }
    } catch (err) {
      console.warn(
        `[TxLifecycleService] writePendingResolvedToTransactionStorage failed for ${txHash}:`,
        err,
      )
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // U1 — Async-send synth-row + proving-progress bridge
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * U1: persist a synthetic Pending row at Confirm tap so the activity feed
   * shows the send before `wallet.sendTx` returns. The row holds the visible
   * recipient + token amount but no `txHash` yet — `patchTxHashForQueue`
   * writes that once submit returns.
   *
   * Also registers the `operationId → queueId` correlation that
   * `subscribeToProvingProgress` reads to route stage events. The mapping
   * MUST be in place before the wallet's first `emitStageStart` fires; the
   * caller (`usePaymentFlow.handleConfirmSend`) achieves this by awaiting
   * `recordPreSubmitSendRow` before dispatching `sendToken({ operationId })`.
   *
   * Idempotent on the map (a re-call with the same op id overwrites). The
   * storage row is appended once per call; callers should guard against
   * double-submit via the queue-id stability check in `handleConfirmSend`.
   */
  async recordPreSubmitSendRow(
    queueId: string,
    operationId: string,
    params: { token: TokenInTxService; recipient: string },
  ): Promise<void> {
    this.operationToQueueId.set(operationId, queueId)
    this.queueIdToOperationId.set(queueId, operationId)
    this.registerRowSource(queueId, "transaction")
    await TransactionStorage.get().addPreSubmitTokenTransaction(
      queueId,
      operationId,
      params.token,
      params.recipient,
    )
  }

  /**
   * U4: persist a synthetic Pending paylink row at Confirm tap so the activity
   * feed shows the in-flight paylink-create before the wallet's deposit tx
   * returns. Mirrors `recordPreSubmitSendRow` for paylink flows: registers
   * the operationId ↔ queueId correlation so `subscribeToProvingProgress`'s
   * stage-event bridge can advance this row's `detailedStatus`, and registers
   * the row source so `cancelPreSubmitByQueueId` routes the cancel to
   * `TransactionStorage.updateTransactionCompletion`.
   *
   * Caller MUST mint `operationId` via `nextOperationId("paylink-create")`
   * before invoking this method, then thread the same id through
   * `paylinkService.createPaylinkContract({ operationId })` so the wallet's
   * proving-progress events emit with the matching correlator. The
   * synthetic row is written under `kind: "paylink-create"` and uses the
   * legacy `emailPaymentAction` field name so stored-row back-compat
   * (per U1) is preserved.
   */
  async recordPreSubmitPaylinkRow(
    queueId: string,
    operationId: string,
    params: {
      action: PaylinkAction
      flavor: "direct" | "email" | "zk"
      token: TokenInTxService
      to?: string
      payToEmailSecret?: string
      obsidionAccountAddress?: string
      partialAddress?: string
      tokenAddress?: string
      paylink?: string
      kind?: "paylink-create" | "paylink-claim" | "paylink-refund"
    },
  ): Promise<void> {
    this.operationToQueueId.set(operationId, queueId)
    this.queueIdToOperationId.set(queueId, operationId)
    this.registerRowSource(queueId, "transaction")
    await TransactionStorage.get().addPreSubmitPaylinkTransaction(queueId, operationId, {
      ...params,
      kind: params.kind ?? "paylink-create",
    })
  }

  /**
   * Persist a synthetic Pending withdraw row at Confirm tap. Wraps the
   * `registerRowSource("withdrawal") + WithdrawalStorage.create(record)` pair
   * that previously lived inline in `useWithdrawFlow.submit`, collapsing it
   * to a single call and ensuring the row source registration cannot be
   * accidentally skipped by future call sites.
   *
   * Deliberate asymmetries vs. `recordPreSubmitSendRow` /
   * `recordPreSubmitPaylinkRow`:
   *
   * 1. **Op-id ↔ queue-id maps are NOT populated.** The
   *    `operationToQueueId` / `queueIdToOperationId` maps drive
   *    `subscribeToProvingProgress`'s bridge, which writes patches into
   *    `TransactionStorage` only (`patchSynthRowAtMining`,
   *    `patchDetailedStatusForQueue`). Withdraw rows live in
   *    `WithdrawalStorage`, so any patch keyed by a withdraw queueId would
   *    silently no-op AND emit a confusing `"[Bridge] patch FAILED"`
   *    console.error on every Mining event. The withdraw flow owns its own
   *    per-flow proving-progress bridge via `detailedStatusOff` in
   *    `useWithdrawFlow.submit()` — that handler reads stage events and
   *    writes to `WithdrawalStorage` directly. Do NOT add op-id population
   *    here without first changing `subscribeToProvingProgress` to
   *    discriminate by row source.
   *
   * 2. **No atomic rollback on failure.** If `WithdrawalStorage.create`
   *    throws, the registry entry stays — same shape as the existing send
   *    and paylink writers (which also leave a stale registry entry on
   *    create failure). The caller is responsible for cleanup via
   *    `unregisterRowSource(record.localId)` in its own catch path.
   *    Adding rollback to only this writer would create a "which writers
   *    roll back, which don't?" cognitive trap. Apply uniformly across all
   *    three or not at all; current call: leave the leak-and-cleanup
   *    pattern uniform.
   */
  async recordPreSubmitWithdrawRow(record: WithdrawalRecord): Promise<void> {
    this.registerRowSource(record.localId, "withdrawal")
    await WithdrawalStorage.get().create(record)
  }

  /**
   * U5: register the storage source that owns `queueId`. Called by every
   * pre-submit synth-row writer (sends/paylinks via `recordPreSubmitSendRow`
   * → `"transaction"`; withdrawals via `recordPreSubmitWithdrawRow` →
   * `"withdrawal"`). The registry is the primary routing input for
   * `cancelPreSubmitByQueueId`; on registry miss, `resolveRowSource` falls
   * back to a persisted-row probe against `WithdrawalStorage`.
   */
  registerRowSource(queueId: string, source: RowSource): void {
    this.rowSourceRegistry.set(queueId.toLowerCase(), source)
  }

  /**
   * U5: free a registry entry on terminalization (CANCELLED / SUCCESS /
   * FAILED). Bounds the registry's lifetime against long sessions. Idempotent.
   */
  unregisterRowSource(queueId: string): void {
    this.rowSourceRegistry.delete(queueId.toLowerCase())
  }

  /**
   * Resolve the storage class that owns `queueId`. Two-tier lookup:
   *
   * 1. **Registry (primary).** Every pre-submit synth-row writer
   *    (`recordPreSubmitSendRow`, `recordPreSubmitPaylinkRow`,
   *    `recordPreSubmitWithdrawRow`) auto-registers the source. In normal
   *    in-flow cancel paths the registry always hits.
   *
   * 2. **Persisted-row probe (fallback).** On registry miss (cold launch /
   *    replay where the in-memory registry is empty), probe
   *    `WithdrawalStorage` directly. Returns `"withdrawal"` if the row
   *    exists there; otherwise falls through to the `"transaction"`
   *    default. The probe is wrapped in a NARROW try/catch that absorbs
   *    only the documented `WithdrawalStorage.get()` un-bootstrapped-
   *    singleton error string — any other error is rethrown so a future
   *    real storage bug isn't silently routed to "transaction".
   *
   * Bootstrap invariant: in production, mobile callers eagerly bootstrap
   * `WithdrawalStorage.get(asyncStorageAdapter)` at app boot, so the probe
   * never hits the catch in normal use. The catch is for front-core unit
   * tests that exercise `cancelPreSubmitByQueueId` for non-withdraw
   * queueIds without initializing WithdrawalStorage.
   *
   * The queueId's `wdraw_*` prefix (minted by `useWithdrawFlow.generateLocalId`)
   * is a debug-readable breadcrumb in the queueId itself — NEVER consulted
   * for routing.
   */
  private resolveRowSource(queueId: string): RowSource {
    const registered = this.rowSourceRegistry.get(queueId.toLowerCase())
    if (registered !== undefined) return registered
    try {
      if (WithdrawalStorage.get().get(queueId) !== null) return "withdrawal"
    } catch (err) {
      if (
        err instanceof Error &&
        err.message === TxLifecycleService.WITHDRAWAL_STORAGE_BOOTSTRAP_ERROR
      ) {
        // Singleton not bootstrapped — no withdraw rows can exist yet.
        // Fall through to "transaction" default.
      } else {
        throw err
      }
    }
    // Invariant: non-withdrawal pre-submit rows MUST live in TransactionStorage. The
    // default-to-"transaction" fallback assumes this; future row-source additions
    // must extend the persisted-row probe above to keep the routing sound.
    return "transaction"
  }

  /**
   * U1: write the real `txHash` onto a synth-row keyed by `queueId` after
   * `wallet.sendTx` resolves. Informational only — the cancel router's
   * submit-boundary discriminator is `detailedStatus`, not `txHash`. The hash
   * lights up race tracking and "view tx" deep links.
   */
  async patchTxHashForQueue(queueId: string, txHash: string): Promise<void> {
    await TransactionStorage.get().patchTxHashForQueue(queueId, txHash)
  }

  /**
   * U4: write the post-submit paylink fields (secret, paylink URL, partial
   * address, token address) onto the paylink synth-row created via
   * `recordPreSubmitPaylinkRow`. These are derived from the deployed paylink
   * contract instance (`getContractInstance`) and the proven tx's offchain
   * effects, both of which are available only AFTER the paylink-create
   * dispatch returns from `paylinkService.createPaylinkContract`.
   */
  async patchPaylinkSynthRow(
    queueId: string,
    fields: {
      payToEmailSecret?: string
      paylink?: string
      partialAddress?: string
      tokenAddress?: string
    },
  ): Promise<void> {
    await TransactionStorage.get().patchPaylinkSynthRow(queueId, fields)
  }

  /**
   * U1 + U5: pre-submit Cancel landing point. Called by the cancel router
   * after the wallet's `requestLocalCancel` triggers an AbortError out of the
   * prove path. Routes by row source (registry primary, persisted-row probe
   * fallback — see `resolveRowSource`) so withdraw queueIds patch
   * `WithdrawalStorage` with `cancelReason: "before-signing"` instead of
   * falling through to `TransactionStorage` (where the row doesn't exist).
   *
   * Send/paylink rows: writes `QueueStatus.CANCELLED` via
   * `updateTransactionCompletion` (which carries the monotonicity guard, so
   * a later in-flight FAILED from the wallet catch path won't clobber).
   * Withdraw rows: writes `phase: "failed"` + `cancelReason: "before-signing"`
   * via `WithdrawalStorage.cancelByLocalId` (the merge's phase-rank silently
   * drops the cancel if the row already reached `done`/`l2_mined`).
   *
   * Also clears the op-id ↔ queue-id maps and frees the row-source registry
   * entry on terminalization.
   */
  async cancelPreSubmitByQueueId(queueId: string): Promise<void> {
    const source = this.resolveRowSource(queueId)
    if (source === "withdrawal") {
      try {
        await WithdrawalStorage.get().cancelByLocalId(queueId, "before-signing")
      } catch (err) {
        // Patch throws on unknown localId — race condition where the row
        // was already removed (e.g. clearAll). Log + swallow; the cancel
        // semantics are best-effort once the row is gone.
        console.warn(
          `[TxLifecycleService] cancelPreSubmitByQueueId(${queueId}) withdrawal patch failed:`,
          err,
        )
      }
    } else {
      await TransactionStorage.get().updateTransactionCompletion(
        queueId,
        QueueStatus.CANCELLED,
      )
    }
    this.clearOperationMapping(queueId)
    this.unregisterRowSource(queueId)
  }

  /**
   * U1 (round-4 MUST-FIX 3, round-5 MUST-FIX 2): wire the bridge listeners
   * independently of the race-tracking attach path. Idempotent — safe to call
   * from both `attach()` (full-account boot) and the test-account boot in
   * `_layout.tsx`. Pre/race stores are NOT required.
   *
   * Wires two listeners:
   *
   * 1. `provingProgress.on('stage-start')` — synchronous in-memory bridge that
   *    flips `TransactionTracker.updateStatus(queueId, mappedStatus)` for the
   *    queue id matching the event's `operationId`. The wallet emits
   *    `Mining` synchronously **before** `aztecNode.sendTx` runs, so the
   *    detail sheet pill / cancel-router `getQueueItem(queueId).status` reads
   *    `MINING` atomically with submit.
   *
   * 2. `TransactionTracker.QUEUE_UPDATE_EVENT` — async write-through so the
   *    persisted `TransactionStorage` row's `detailedStatus` catches up. The
   *    activity feed re-renders on the `transactionsUpdated` event from the
   *    storage save. Eventually-consistent vs the in-memory tracker; the
   *    cancel router does NOT read from this path.
   *
   * Stage → QueueStatus mapping (per plan U1):
   *   Simulating → SIMULATING
   *   Witgen     → PROVING   (witgen is part of the prove pipeline UX-wise)
   *   Proving    → PROVING
   *   Mining     → MINING
   *
   * Stage events whose `operationId` doesn't match any known queue id (e.g.
   * the wallet emitted before `recordPreSubmitSendRow` ran, or the row was
   * already terminalized) are dropped silently — the bridge degrades
   * gracefully rather than throwing.
   */
  subscribeToProvingProgress(): void {
    if (this.provingProgressBridgeWired) return
    this.provingProgressBridgeWired = true

    const onStageStart = (e: {
      stage: ProvingStage
      operationId?: string
      txHash?: string
    }) => {
      if (e.operationId === undefined) return
      const queueId = this.operationToQueueId.get(e.operationId)
      if (queueId === undefined) return
      const mapped = mapProvingStageToQueueStatus(e.stage)
      if (mapped === undefined) return

      // Always update the in-memory tracker so the queue snapshot reflects
      // the new stage (drives `QUEUE_UPDATE_EVENT` consumers + cancel
      // router state checks).
      TransactionTracker.getInstance().updateStatus(queueId, mapped)

      // For the MINING + real-txHash event (the wallet emits this BEFORE
      // `aztecNode.sendTx` runs so the cancel-eligible mempool window
      // opens with the real hash already on the synth row), use the
      // ATOMIC writer. Two separate `void` writes would race on the
      // load → mutate → save cycle — last writer wins, can lose either
      // detailedStatus or txHash (Codex round-N MUST-FIX 1).
      //
      // For all other stages (or Mining without txHash, e.g. parked
      // resume that didn't pass the hash), fall through to the queue-
      // update bridge below which patches detailedStatus alone via
      // `patchDetailedStatusForQueue`.
      if (e.stage === ProvingStage.Mining && e.txHash !== undefined) {
        void TransactionStorage.get()
          .patchSynthRowAtMining(queueId, mapped, e.txHash)
          .catch((err) =>
            console.error("[Bridge] patchSynthRowAtMining FAILED", err),
          )
      }
    }
    provingProgress.on("stage-start", onStageStart)
    this.bridgeTeardowns.push(() => provingProgress.off("stage-start", onStageStart))

    const onQueueUpdate = (queue: TransactionQueueItem[]) => {
      for (const item of queue) {
        if (!this.queueIdToOperationId.has(item.id)) continue
        void TransactionStorage.get()
          .patchDetailedStatusForQueue(item.id, item.status)
          .catch((err) =>
            console.error("[Bridge] patchDetailedStatusForQueue FAILED", err),
          )
      }
    }
    const tracker = TransactionTracker.getInstance()
    tracker.on(QUEUE_UPDATE_EVENT, onQueueUpdate)
    this.bridgeTeardowns.push(() => tracker.off(QUEUE_UPDATE_EVENT, onQueueUpdate))
  }

  /** Internal: drop both directions of the op-id ↔ queue-id mapping. */
  private clearOperationMapping(queueId: string): void {
    const opId = this.queueIdToOperationId.get(queueId)
    if (opId !== undefined) this.operationToQueueId.delete(opId)
    this.queueIdToOperationId.delete(queueId)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // NEW race-tracking surface (was the entirety of TxRaceTrackingService)
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Persist-then-submit choke point for Cancel / Speed Up. Closes the crash
   * window: the TxRaceStorage record lands BEFORE `node.sendTx` runs so a
   * crash during submission is recoverable from disk.
   *
   * If `provenReplacementTx === undefined`, the wallet's R6 already-mined
   * probe skipped. We write a terminal `already-mined-skip` record — no fee,
   * no race.
   *
   * On `send` rejection, classification follows R15 fence-precedence:
   *   1. replacement.M+ → `mined-as-replacement`
   *   2. original.M+    → `mined-as-original`
   *   3. original.M-, C not yet mined → keep polling (transitional 'original-reverted')
   *   4. else → `submit-error: submit-rejected-duplicate-nullifier-unknown`,
   *      keep polling.
   * Non-duplicate-nullifier rejections terminalize as `submit-error:
   * submit-rejected-other`.
   */
  /**
   * Mark `originalTxHash` as having a Cancel (or future Speed-Up /
   * auto-retry) prove in progress.
   *
   * Hook entry point for cancel callers — and any future replacement
   * caller using the kept SDK primitive — before they enter the
   * ~12-15s prove. Closes the SUCCESS-flicker window documented on the
   * `racesInPrep` field above. Idempotent — repeated claims for the
   * same hash are harmless.
   */
  claimRaceInPrep(originalTxHash: string): void {
    this.racesInPrep.add(originalTxHash.toLowerCase())
  }

  /**
   * Release a `claimRaceInPrep` claim. Called by the hook on early-bail
   * paths (no-pending-record, prove-failed) AND after `startRace`
   * completes — once `startRace` writes the persisted race record, the
   * existing `raceStorage.get()` check in the SUCCESS writers
   * supersedes the in-memory claim, and leaving the claim around
   * indefinitely would block recovery if the user later sends an
   * unrelated tx that happens to reuse a hash (impossible in practice
   * but cheap to keep tidy).
   */
  releaseRaceInPrep(originalTxHash: string): void {
    this.racesInPrep.delete(originalTxHash.toLowerCase())
  }

  /**
   * True if a Cancel/Speed-Up prove for `originalTxHash` is in progress.
   * Consulted by `handlePendingOnly` (this file) and the activity row's
   * `usePaymentFlow.ts` `.then` SUCCESS write to skip a premature
   * terminal write that the race classifier would override seconds later.
   */
  isRaceInPrep(originalTxHash: string): boolean {
    return this.racesInPrep.has(originalTxHash.toLowerCase())
  }

  async startRace(
    originalTxHash: string,
    kind: ReplacementLegKind,
    provenReplacementTx?: ProvenReplacementTx,
    feeMultiplier: number = kind === "cancel" ? 2.5 : 2,
    options?: { replacementTxHashOverride?: string },
  ): Promise<void> {
    this.requireAttached("startRace")
    const submittedAt = this.now()

    if (provenReplacementTx === undefined) {
      const record: TxRaceRecord = {
        originalTxHash,
        replacementTxHash: undefined,
        kind,
        feeMultiplier,
        status: "racing",
        submittedAt,
        deadlineAt: submittedAt + RACE_DEADLINE_MS,
        terminalState: "already-mined-skip",
        terminalAt: submittedAt,
      }
      await this.raceStorage!.create(record)
      // C4: original tx already mined → mirror SUCCESS onto the row.
      await this.writeTerminalToTransactionStorage({
        txHash: originalTxHash,
        terminalState: "already-mined-skip",
        kind,
      })
      this.emitTerminalForRecord(record)
      return
    }

    const replacementTxHash =
      options?.replacementTxHashOverride ??
      (provenReplacementTx as unknown as { getTxHash?: () => { toString(): string } })
        .getTxHash?.()
        ?.toString() ??
      ""

    const submittingRecord: TxRaceRecord = {
      originalTxHash,
      replacementTxHash,
      kind,
      feeMultiplier,
      status: "submitting",
      submittedAt,
      deadlineAt: submittedAt + RACE_DEADLINE_MS,
    }
    await this.raceStorage!.create(submittingRecord)

    try {
      await provenReplacementTx.send({ wait: NO_WAIT_SENTINEL })
      const racingRecord: TxRaceRecord = { ...submittingRecord, status: "racing" }
      await this.raceStorage!.create(racingRecord)
      this.emitListeners({
        type: "race-status-change",
        originalTxHash,
        record: racingRecord,
      })
      this.ensurePollingStarted()
    } catch (err) {
      await this.handleSubmitRejection(submittingRecord, err)
    }
  }

  /**
   * Hook escape hatch when `proveCancel`/`proveSpeedUp` rejects (e.g. AbortError
   * during the replacement's prove). The wallet's catch path calls this so the
   * activity feed sees a terminal record without spinning a polling loop.
   */
  async recordSubmitError(
    originalTxHash: string,
    reason: TxRaceErrorReason,
    kind: ReplacementLegKind = "cancel",
    feeMultiplier: number = 2.5,
  ): Promise<void> {
    this.requireAttached("recordSubmitError")
    const submittedAt = this.now()
    const record: TxRaceRecord = {
      originalTxHash,
      replacementTxHash: undefined,
      kind,
      feeMultiplier,
      status: "racing",
      submittedAt,
      deadlineAt: submittedAt + RACE_DEADLINE_MS,
      terminalState: "submit-error",
      errorReason: reason,
      terminalAt: submittedAt,
    }
    await this.raceStorage!.create(record)
    this.emitTerminalForRecord(record)
  }

  /** Read accessor for the React hook layer. */
  getRace(originalTxHash: string): TxRaceRecord | null {
    if (!this.raceStorage) return null
    return this.raceStorage.get(originalTxHash)
  }

  /** Subscribe to all lifecycle events (race + pending + expiry). */
  subscribe(listener: TxLifecycleListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Polling loop + classifier
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Idempotent: starts the unified 1Hz polling loop if not already running.
   * The listener attached at `attach` time also calls this so the loop spins
   * up when the wallet creates its first record.
   */
  private ensurePollingStarted(): void {
    if (!this.pendingTxStore || !this.raceStorage || !this.node) return
    if (this.pollIntervalHandle !== null) return
    this.pollIntervalHandle = this.scheduler.setInterval(
      () => void this.runPollingTick(),
      POLL_INTERVAL_MS,
    )
  }

  private ensureExpirySweepStarted(): void {
    if (this.expirySweepHandle !== null) return
    if (!this.pendingTxStore) return
    this.expirySweepHandle = this.scheduler.setInterval(
      () => void this.runExpirySweep(),
      EXPIRY_SWEEP_INTERVAL_MS,
    )
  }

  /** Test/cleanup helper. */
  private stop(): void {
    if (this.pollIntervalHandle !== null) {
      this.scheduler.clearInterval(this.pollIntervalHandle)
      this.pollIntervalHandle = null
    }
    if (this.expirySweepHandle !== null) {
      this.scheduler.clearInterval(this.expirySweepHandle)
      this.expirySweepHandle = null
    }
    if (this.pendingStoreUnsubscribe) {
      this.pendingStoreUnsubscribe()
      this.pendingStoreUnsubscribe = null
    }
    this.listeners.clear()
    this.activeProbes.clear()
    this.activeExpirations.clear()
    this.slowedToFiveSec.clear()
    this.slowedToThirtySec.clear()
    this.rpcErrorSince.clear()
    // U1 bridge teardown — fires `provingProgress.off` and tracker.off so the
    // singleton-style global emitter is left clean for the next `get(...)`.
    for (const teardown of this.bridgeTeardowns) {
      try {
        teardown()
      } catch (err) {
        console.warn("[TxLifecycleService] bridge teardown threw:", err)
      }
    }
    this.bridgeTeardowns = []
    this.provingProgressBridgeWired = false
    this.operationToQueueId.clear()
    this.queueIdToOperationId.clear()
    this.registeredCoordinationLoops.clear()
    this.pendingTxStore = null
    this.raceStorage = null
    this.node = null
  }

  /**
   * One polling tick. Walks the union `{ TxRaceStorage.list() } ∪
   * { pendingTxStore.list() }` keyed by `originalTxHash`. Race entries are
   * classified via `handleRace`; pending-only entries via
   * `handlePendingOnly` (which contains the stale-tick race-creation guard).
   */
  async runPollingTick(): Promise<void> {
    if (!this.pendingTxStore || !this.raceStorage || !this.node) return
    if (this.tickInFlight) return
    this.tickInFlight = true
    this.tickCount++

    const tickStart = this.now()
    const limiter = makeLimiter(RECEIPT_CONCURRENCY_LIMIT)

    try {
      const raceRecords = this.raceStorage.list()
      const pendingRecords = await this.pendingTxStore.list()

      const raceByHash = new Map<string, TxRaceRecord>()
      for (const r of raceRecords) raceByHash.set(r.originalTxHash.toLowerCase(), r)

      const pendingByHash = new Map<string, PendingTxRecord>()
      for (const p of pendingRecords) pendingByHash.set(p.txHash.toLowerCase(), p)

      const unionHashes = new Set<string>([...raceByHash.keys(), ...pendingByHash.keys()])

      const work: Array<Promise<void>> = []
      for (const hashKey of unionHashes) {
        const race = raceByHash.get(hashKey)
        const pending = pendingByHash.get(hashKey)

        if (this.shouldSkipForBackoff(hashKey)) continue

        if (race) {
          if (race.terminalState !== undefined) continue
          work.push(limiter(() => this.handleRace(race, pending, hashKey)))
        } else if (pending) {
          work.push(limiter(() => this.handlePendingOnly(pending, hashKey)))
        }
      }
      await Promise.all(work)
    } finally {
      const elapsed = this.now() - tickStart
      if (
        elapsed > SLOW_TICK_THRESHOLD_MS &&
        this.now() - this.lastSlowWarnAt > SLOW_TICK_WARN_INTERVAL_MS
      ) {
        console.warn(`[TxLifecycleService] slow tick: ${elapsed}ms`)
        this.lastSlowWarnAt = this.now()
      }
      this.tickInFlight = false
    }
  }

  /**
   * Skip a tick for a hash if it's in the 30s cadence bucket (we still want
   * to poll, but at lower frequency). Approximate bucketing via tickCount
   * modulo arithmetic — exact 5s/30s cadence is delivered by skipping
   * intermediate ticks.
   */
  private shouldSkipForBackoff(hashKey: string): boolean {
    if (this.slowedToThirtySec.has(hashKey)) {
      return this.tickCount % 30 !== 0
    }
    if (this.slowedToFiveSec.has(hashKey)) {
      return this.tickCount % 5 !== 0
    }
    return false
  }

  /**
   * Handle a hash with a race record. Polls both legs (where present),
   * classifies via the R15 4×4 matrix, and writes terminal status atomically:
   *   1. TxRaceStorage.create (terminal fields)
   *   2. pendingTxStore.remove (single-writer for post-submit)
   *   3. Subscriber emit
   */
  private async handleRace(
    race: TxRaceRecord,
    pending: PendingTxRecord | undefined,
    hashKey: string,
  ): Promise<void> {
    const replacementHash = race.replacementTxHash

    const oReceipt = await this.tryGetReceipt(race.originalTxHash, hashKey)

    let cReceipt: TxReceiptLike | "rpc-error" | undefined = undefined
    if (replacementHash) {
      cReceipt = await this.tryGetReceipt(replacementHash, hashKey)
    }

    const oState = receiptState(oReceipt)
    const cState = receiptState(cReceipt)

    const terminal = classifyRaceTerminal(oState, cState)
    if (terminal) {
      console.log("[TxLifecycleService] handleRace: classified terminal", {
        originalTxHash: race.originalTxHash,
        replacementTxHash: replacementHash,
        kind: race.kind,
        oState,
        cState,
        terminal,
      })
      // H5 (cancel-tx review): clear `errorReason` on a clean terminal so a
      // prior `submit-rejected-duplicate-nullifier-unknown` racing record
      // doesn't bleed through as the terminal record's reason. Submit-error
      // terminals own their own write paths and set `errorReason` explicitly
      // — those paths bypass this block.
      const finalRecord: TxRaceRecord = {
        ...race,
        status: "racing",
        terminalState: terminal,
        terminalAt: this.now(),
        errorReason: undefined,
      }
      await this.raceStorage!.create(finalRecord)
      if (pending) {
        await this.pendingTxStore!.remove(pending.txHash)
      }
      // C4 (cancel-tx review): mirror the terminal state onto the original
      // transaction's row so the activity feed flips out of PENDING.
      await this.writeTerminalToTransactionStorage({
        txHash: race.originalTxHash,
        terminalState: terminal,
        kind: race.kind,
      })
      this.cleanupHashTracking(hashKey)
      this.emitTerminalForRecord(finalRecord)
      return
    }

    const transitional = classifyTransitional(oState, cState)
    if (transitional) {
      this.emitListeners({
        type: "race-transitional",
        originalTxHash: race.originalTxHash,
        signal: transitional,
      })
    }

    const elapsed = this.now() - race.submittedAt
    if (elapsed > RACE_DEADLINE_MS + RACE_BACKOFF_5MIN_MS) {
      this.slowedToThirtySec.add(hashKey)
      this.slowedToFiveSec.delete(hashKey)
    } else if (elapsed > RACE_DEADLINE_MS) {
      this.slowedToFiveSec.add(hashKey)
    }

    if (this.checkRpcIssue(hashKey)) {
      this.emitListeners({
        type: "race-transitional",
        originalTxHash: race.originalTxHash,
        signal: "rpc-issue",
      })
    }
  }

  /**
   * Handle a hash with only a pending record (no race). Probes the original
   * receipt; on terminal evidence performs a stale-tick re-check guard before
   * terminalizing — if a `TxRaceStorage` record materialized while
   * `getTxReceipt` was awaiting, abort terminalization for this tick (the
   * next tick will treat it as a race).
   */
  private async handlePendingOnly(
    pending: PendingTxRecord,
    hashKey: string,
  ): Promise<void> {
    const oReceipt = await this.tryGetReceipt(pending.txHash, hashKey)
    if (oReceipt === "rpc-error") return

    if (oReceipt.isPending()) return

    // STALE-TICK RACE-CREATION GUARD (round-9 BLOCKER #1):
    // Re-read TxRaceStorage synchronously. If a race entry now exists, the
    // user tapped Cancel/Speed Up while our `getTxReceipt` was awaiting. The
    // pending-only branch must NOT terminalize this tick — the next tick
    // will route this hash to `handleRace`.
    const raceNow = this.raceStorage!.get(pending.txHash)
    if (raceNow !== null) return

    // RACE-IN-PREP GUARD: if the user is currently proving a Cancel/Speed-Up
    // for this tx (the prove takes ~12-15s before `startRace` persists the
    // race record), skip the SUCCESS write so the race classifier owns the
    // terminal. Without this guard, an original that mines mid-prove would
    // write SUCCESS, then `writeTerminalToTransactionStorage` would override
    // a few seconds later — visible as a SUCCESS-then-CANCELLED flicker.
    if (this.isRaceInPrep(pending.txHash)) return

    if (oReceipt.isMined()) {
      const outcome: "success" | "reverted" = oReceipt.hasExecutionSucceeded()
        ? "success"
        : "reverted"
      await this.pendingTxStore!.remove(pending.txHash)
      // C4: mirror the terminal status onto the row so it flips out of PENDING.
      await this.writePendingResolvedToTransactionStorage(pending.txHash, outcome)
      this.cleanupHashTracking(hashKey)
      this.emitListeners({
        type: "pending-resolved",
        txHash: pending.txHash,
        outcome,
      })
      return
    }

    if (oReceipt.isDropped()) {
      await this.pendingTxStore!.remove(pending.txHash)
      await this.writePendingResolvedToTransactionStorage(pending.txHash, "dropped")
      this.cleanupHashTracking(hashKey)
      this.emitListeners({
        type: "pending-resolved",
        txHash: pending.txHash,
        outcome: "dropped",
      })
    }
  }

  /**
   * `getTxReceipt` wrapper with try/catch + RPC-error timestamp bookkeeping.
   * Returns the literal `'rpc-error'` sentinel on failure so the caller can
   * keep the per-hash semaphore math straight without juggling a separate
   * channel.
   */
  private async tryGetReceipt(
    txHash: string,
    hashKey: string,
  ): Promise<TxReceiptLike | "rpc-error"> {
    try {
      const receipt = await this.node!.getTxReceipt(txHash)
      this.rpcErrorSince.delete(hashKey)
      return receipt
    } catch {
      if (!this.rpcErrorSince.has(hashKey)) {
        this.rpcErrorSince.set(hashKey, this.now())
      }
      return "rpc-error"
    }
  }

  private checkRpcIssue(hashKey: string): boolean {
    const since = this.rpcErrorSince.get(hashKey)
    if (since === undefined) return false
    return this.now() - since >= RPC_ERROR_TRIGGER_MS
  }

  private cleanupHashTracking(hashKey: string): void {
    this.slowedToFiveSec.delete(hashKey)
    this.slowedToThirtySec.delete(hashKey)
    this.rpcErrorSince.delete(hashKey)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Submit-rejection classifier
  // ─────────────────────────────────────────────────────────────────────────

  private async handleSubmitRejection(
    submittingRecord: TxRaceRecord,
    err: unknown,
  ): Promise<void> {
    const isDuplicateNullifier = this.duplicateNullifierMatcher(err)
    if (!isDuplicateNullifier) {
      const finalRecord: TxRaceRecord = {
        ...submittingRecord,
        status: "racing",
        terminalState: "submit-error",
        errorReason: "submit-rejected-other",
        terminalAt: this.now(),
      }
      await this.raceStorage!.create(finalRecord)
      this.emitTerminalForRecord(finalRecord)
      return
    }

    const node = this.node!
    let oReceipt: TxReceiptLike | undefined
    let cReceipt: TxReceiptLike | undefined
    try {
      oReceipt = await node.getTxReceipt(submittingRecord.originalTxHash)
    } catch {
      oReceipt = undefined
    }
    try {
      if (submittingRecord.replacementTxHash) {
        cReceipt = await node.getTxReceipt(submittingRecord.replacementTxHash)
      }
    } catch {
      cReceipt = undefined
    }

    if (cReceipt?.isMined() && cReceipt.hasExecutionSucceeded()) {
      // H5: same invariant as handleRace — clean terminal carries no errorReason.
      const finalRecord: TxRaceRecord = {
        ...submittingRecord,
        status: "racing",
        terminalState: "mined-as-replacement",
        terminalAt: this.now(),
        errorReason: undefined,
      }
      await this.raceStorage!.create(finalRecord)
      // C4: writeback to TransactionStorage.
      await this.writeTerminalToTransactionStorage({
        txHash: submittingRecord.originalTxHash,
        terminalState: "mined-as-replacement",
        kind: submittingRecord.kind,
      })
      this.emitTerminalForRecord(finalRecord)
      return
    }
    if (oReceipt?.isMined() && oReceipt.hasExecutionSucceeded()) {
      const finalRecord: TxRaceRecord = {
        ...submittingRecord,
        status: "racing",
        terminalState: "mined-as-original",
        terminalAt: this.now(),
        errorReason: undefined,
      }
      await this.raceStorage!.create(finalRecord)
      await this.writeTerminalToTransactionStorage({
        txHash: submittingRecord.originalTxHash,
        terminalState: "mined-as-original",
        kind: submittingRecord.kind,
      })
      this.emitTerminalForRecord(finalRecord)
      return
    }
    if (oReceipt?.isMined() && !oReceipt.hasExecutionSucceeded()) {
      // Original reverted, replacement not yet mined → keep polling.
      const racingRecord: TxRaceRecord = {
        ...submittingRecord,
        status: "racing",
      }
      await this.raceStorage!.create(racingRecord)
      this.emitListeners({
        type: "race-transitional",
        originalTxHash: submittingRecord.originalTxHash,
        signal: "original-reverted",
      })
      this.ensurePollingStarted()
      return
    }

    // Else → submit-error 'submit-rejected-duplicate-nullifier-unknown',
    // and continue polling (status remains 'racing' so the unified poll loop
    // picks the record up). The terminalState is set so subscribers can
    // surface the partial-failure state, but the polling loop's
    // `terminalState !== undefined` skip means we'd stop polling — that's
    // wrong per R16 "keep polling on both legs until terminal". Override:
    // store `terminalState: undefined` and rely on the errorReason field
    // alone to surface the error to subscribers.
    const racingRecord: TxRaceRecord = {
      ...submittingRecord,
      status: "racing",
      errorReason: "submit-rejected-duplicate-nullifier-unknown",
    }
    await this.raceStorage!.create(racingRecord)
    this.emitListeners({
      type: "race-status-change",
      originalTxHash: submittingRecord.originalTxHash,
      record: racingRecord,
    })
    this.ensurePollingStarted()
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Resume + expiry sweep
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Single cold-launch / `AppState.change → 'active'` entry point. Idempotent
   * via `activeProbes`. Walks `pendingTxStore.list()` ∪ `TxRaceStorage.list()`
   * and ensures the unified polling loop is running. Records that landed
   * before the listener-attachment are caught here.
   */
  async resumeAll(): Promise<void> {
    this.requireAttached("resumeAll")
    const races = this.raceStorage!.list()
    const pendings = await this.pendingTxStore!.list()

    for (const race of races) {
      const k = race.originalTxHash.toLowerCase()
      if (this.activeProbes.has(k)) continue
      this.activeProbes.add(k)
    }
    for (const p of pendings) {
      const k = p.txHash.toLowerCase()
      if (this.activeProbes.has(k)) continue
      this.activeProbes.add(k)
    }
    this.ensurePollingStarted()
    this.ensureExpirySweepStarted()
  }

  /**
   * Sweep tick — drives `expireAndTerminalize` for every record in
   * `pendingTxStore.listExpired()`. Triggered by 60s `setInterval` AND by
   * AppState 'active' transition (callers invoke `runExpirySweep()` on
   * foreground). Per-tick observation past `expiresAtMs` is also funneled
   * here via `expireAndTerminalize`.
   */
  async runExpirySweep(): Promise<void> {
    if (!this.pendingTxStore) return
    const expired = await this.pendingTxStore.listExpired()
    for (const record of expired) {
      await this.expireAndTerminalize(record.txHash)
    }
  }

  /**
   * Atomic terminalization sequence for an expired record. Concurrent triggers
   * dedupe via `activeExpirations` (Codex round-5 BLOCKER #3).
   *
   *   1. Terminalize any TxRaceStorage record → `submit-error: original-tx-expired`.
   *   2. Emit subscriber event (TransactionStorage row patching is wired in U10).
   *   3. `pendingTxStore.removeExpired(txHash)`.
   */
  async expireAndTerminalize(txHash: string): Promise<void> {
    if (!this.pendingTxStore || !this.raceStorage) return
    if (this.activeExpirations.has(txHash)) return
    this.activeExpirations.add(txHash)
    try {
      const race = this.raceStorage.get(txHash)
      if (race && !race.terminalState) {
        await this.raceStorage.create({
          ...race,
          terminalState: "submit-error",
          errorReason: "original-tx-expired",
          terminalAt: this.now(),
        })
      }
      // C4: an expired pending record means the original tx is dead on chain
      // (kernel `expirationTimestamp` lapsed). Mark the row FAILED.
      await this.writePendingResolvedToTransactionStorage(txHash, "dropped")
      this.emitListeners({ type: "pending-expired", txHash })
      try {
        await this.pendingTxStore.removeExpired(txHash)
      } catch (err) {
        // Defensive: removeExpired throws on a non-expired record; swallow so
        // the dedupe set is released and the next sweep retries.
        console.warn(`[TxLifecycleService] removeExpired threw for ${txHash}:`, err)
      }
    } finally {
      this.activeExpirations.delete(txHash)
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Internal
  // ─────────────────────────────────────────────────────────────────────────

  private emitListeners(event: TxLifecycleEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (err) {
        console.warn("[TxLifecycleService] listener threw:", err)
      }
    }
  }

  private emitTerminalForRecord(record: TxRaceRecord): void {
    if (!record.terminalState) return
    this.emitListeners({
      type: "race-terminal",
      originalTxHash: record.originalTxHash,
      record,
    })
    // Forward to proving-progress's terminal-state event for any global
    // subscriber (mobile UI overlays). `record.kind` is `ReplacementLegKind`
    // (cancel | speedup) — race terminal states only carry replacement-leg
    // kinds per the per-state discriminator in TerminalStateEvent.
    const kind: ReplacementLegKind = record.kind
    const evt: TerminalStateEvent = {
      state: record.terminalState as Exclude<TxRaceTerminalState, "cancelled-local">,
      kind,
      ...(record.errorReason ? { reason: record.errorReason } : {}),
    }
    try {
      provingProgress.emitTerminalState(evt)
    } catch (err) {
      console.warn("[TxLifecycleService] emitTerminalState threw:", err)
    }
  }

  private requireAttached(label: string): void {
    if (!this.pendingTxStore || !this.raceStorage || !this.node) {
      throw new Error(
        `[TxLifecycleService] ${label}() called before TxLifecycleService.get(opts) was wired with race-tracking dependencies.`,
      )
    }
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Pure classifier helpers (R15 4×4 matrix encoding + transitional signals)
// ───────────────────────────────────────────────────────────────────────────

type LegState = "M+" | "M-" | "P" | "D" | "absent"

function receiptState(
  r: TxReceiptLike | "rpc-error" | undefined,
): LegState {
  if (r === undefined) return "absent"
  if (r === "rpc-error") return "P"
  if (r.isMined()) return r.hasExecutionSucceeded() ? "M+" : "M-"
  if (r.isDropped()) return "D"
  return "P"
}

/**
 * R15 4×4 matrix → terminal state (or null if not yet terminal).
 *
 * | O \ C | M+                   | M-                | D                    | P                    |
 * |-------|----------------------|-------------------|----------------------|----------------------|
 * | M+    | (impossible)         | mined-as-original | mined-as-original    | mined-as-original    |
 * | M-    | mined-as-replacement | both-failed       | both-failed          | (transitional)       |
 * | D     | mined-as-replacement | both-failed       | both-failed          | (poll-only-on-C)     |
 * | P     | mined-as-replacement | (transitional)    | (transitional)       | (no evidence)        |
 *
 * `absent` (no replacement-leg hash, e.g. already-mined-skip path) is treated
 * as P for the matrix lookup — a missing receipt offers no evidence.
 */
/**
 * C4 helper: map a race terminal state + replacement kind to the matching
 * `QueueStatus` for the ORIGINAL transaction's row.
 *
 *   - mined-as-original / already-mined-skip → SUCCESS (original mined)
 *   - mined-as-replacement                   → CANCELLED (kind=cancel) /
 *                                               REPLACED (kind=speedup)
 *   - both-failed                            → FAILED
 *   - submit-error / cancelled-local         → undefined (don't write — those
 *                                               describe a replacement-leg
 *                                               failure or a pre-submit
 *                                               local-cancel; the original
 *                                               row's outcome is decided by
 *                                               its own pending-only path)
 */
function mapTerminalToQueueStatus(
  terminal: TxRaceTerminalState,
  kind: ReplacementLegKind,
):
  | QueueStatus.SUCCESS
  | QueueStatus.FAILED
  | QueueStatus.CANCELLED
  | QueueStatus.REPLACED
  | undefined {
  switch (terminal) {
    case "mined-as-original":
    case "already-mined-skip":
      return QueueStatus.SUCCESS
    case "mined-as-replacement":
      return kind === "speedup" ? QueueStatus.REPLACED : QueueStatus.CANCELLED
    case "both-failed":
      return QueueStatus.FAILED
    case "submit-error":
    case "cancelled-local":
      return undefined
  }
}

/**
 * U1: map a `ProvingStage` (the wallet's local-prove pipeline event) to its
 * `QueueStatus` UI counterpart. Witgen and Proving both surface as `PROVING`
 * because the activity-feed pill / detail-sheet stage feed treats witness
 * generation as part of the prove step from the user's perspective. `Mining`
 * is the post-submit stage — emitted by `wallet.sendTx` synchronously before
 * `aztecNode.sendTx` runs — so the cancel router's pre/post-submit
 * discriminator flips on the same tick.
 */
function mapProvingStageToQueueStatus(stage: ProvingStage): QueueStatus | undefined {
  switch (stage) {
    case ProvingStage.Simulating:
      return QueueStatus.SIMULATING
    case ProvingStage.Witgen:
      return QueueStatus.PROVING
    case ProvingStage.Proving:
      return QueueStatus.PROVING
    case ProvingStage.Mining:
      return QueueStatus.MINING
    default:
      return undefined
  }
}

function classifyRaceTerminal(o: LegState, c: LegState): TxRaceTerminalState | null {
  if (c === "M+") return "mined-as-replacement"
  if (o === "M+") return "mined-as-original"
  if ((o === "M-" || o === "D") && (c === "M-" || c === "D")) return "both-failed"
  return null
}

function classifyTransitional(
  o: LegState,
  c: LegState,
): TxRaceTransitionalSignal | null {
  if (o === "M-" && (c === "P" || c === "absent")) return "original-reverted"
  if ((o === "P" || o === "absent") && c === "M-") return "replacement-tx-reverted"
  if ((o === "P" || o === "absent") && c === "D") return "replacement-tx-dropped"
  return null
}
