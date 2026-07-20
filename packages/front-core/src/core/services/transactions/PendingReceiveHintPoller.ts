/**
 * PendingReceiveHintPoller — drives the receiver-side pending-hint pipeline.
 *
 * For each `status='pending'` record in the `PendingReceiveHintStore`, the
 * poller calls `node.getTxReceipt(txHash)`. When the receipt is mined (i.e.
 * has a `blockNumber`), it reconstructs the verifier inputs with that
 * receipt-derived block number (overriding the sender's hint) and invokes
 * the injected `ITokenTransferVerifier`.
 *
 * Outcomes per tick, per record:
 *   - `expiresAt <= now`               → markDiscarded('expired')
 *   - getTxReceipt throws              → applyPatch(lastCheckError); stays pending
 *   - receipt.status === 'dropped'     → markDiscarded('dropped')
 *   - receipt.blockNumber === undefined → applyPatch(lastCheckedAt); stays pending
 *   - verifier.verify({ ok: true })     → addIncomingTokenTransaction (anchored
 *                                          at receipt.blockNumber) + tracker.track
 *                                          + markPromoted
 *   - verifier.verify({ ok: false })    → retryCount++; if cap exhausted →
 *                                          markDiscarded('claim_invalid')
 *
 * The per-tick walk delegates to `PendingCoordinationLoop`; this class owns
 * `start` / `stop` / `tickNow` coalescing and the active-context predicate.
 *
 * Lifecycle mirrors `XmtpInboxReceiverDriver`:
 *   - `start({ account, network })` sets active context + runs an immediate tick.
 *   - `stop()` clears the timer + context.
 *   - Account/network switch = `stop()` then `start(newContext)`.
 *   - Concurrent `tickNow` calls coalesce via the `tickInFlight` guard.
 */

import { ConfirmationTracker } from "./ConfirmationTracker"
import { PendingCoordinationLoop } from "../coordination/PendingCoordinationLoop"
import type { AttemptOutcome } from "../coordination/types"
import type {
  ITokenTransferVerifier,
  NewIncomingTokenTx,
  TransferEventClaimsEnvelope,
} from "../../../xmtp/receiverTypes"
import type { TokenTransaction } from "../../../types/transactions"
import type { NodeLike, TxReceiptLike } from "./nodeLike"
import { globalEventEmitter } from "../GlobalEventEmitter"
import { makeHintKey, type PendingReceiveHintStore } from "./PendingReceiveHintStore"
import {
  PENDING_HINT_POLL_INTERVAL_MS,
  PENDING_HINT_VERIFIER_RETRY_LIMIT,
  type PendingHintDiscardReason,
  type PendingReceiveHintRecord,
} from "./types"
import { logger } from "src/utils/logger"

const STORE_LABEL = "PendingReceiveHintPoller"

export interface PendingReceiveHintPollerContext {
  accountAddress: string
  networkId: string
}

export interface PendingReceiveHintPollerTransactionStore {
  addIncomingTokenTransaction(
    input: NewIncomingTokenTx,
  ): Promise<{ tx: TokenTransaction; inserted: boolean }>
}

/** Watch-set registration surface; satisfied by `ConfirmationTracker`. */
export interface PromotionTrackerLike {
  track(txHash: string, anchor?: { blockNumber?: number; blockHash?: string }): void
}

export interface PendingReceiveHintPollerOptions {
  store: PendingReceiveHintStore
  node: NodeLike
  verifier: ITokenTransferVerifier
  transactionStore: PendingReceiveHintPollerTransactionStore
  /** Defaults to the `ConfirmationTracker` singleton. Injectable for tests. */
  tracker?: PromotionTrackerLike
  /** Optional callback fired after a hint is promoted. */
  onPromoted?: (record: PendingReceiveHintRecord) => void
  /** Default `PENDING_HINT_POLL_INTERVAL_MS`. */
  pollIntervalMs?: number
  /** Test-only scheduler override. Defaults to global setTimeout/clearTimeout. */
  scheduler?: {
    setTimeout: (cb: () => void, ms: number) => unknown
    clearTimeout: (handle: unknown) => void
  }
  /** Clock override for tests. */
  now?: () => number
  /**
   * Subscribe to "a new pending hint was written" so the poller can wake from
   * its idle state (it stops rescheduling when no hints are pending) without
   * waiting for the next foreground transition. Returns an unsubscribe fn.
   * Defaults to the global `pendingHintAdded` event. Injectable for tests.
   */
  subscribeHintAdded?: (listener: () => void) => () => void
}

export class PendingReceiveHintPoller {
  private hintStore: PendingReceiveHintStore
  private node: NodeLike
  private verifier: ITokenTransferVerifier
  private transactionStore: PendingReceiveHintPollerTransactionStore
  private tracker?: PromotionTrackerLike
  private onPromoted?: (record: PendingReceiveHintRecord) => void
  private pollIntervalMs: number
  private scheduler: NonNullable<PendingReceiveHintPollerOptions["scheduler"]>
  private now: () => number
  private loop: PendingCoordinationLoop<
    PendingReceiveHintRecord,
    PendingHintDiscardReason
  >

  private activeContext: PendingReceiveHintPollerContext | undefined = undefined
  private running = false
  private tickInFlight = false
  private timer: unknown = undefined
  private subscribeHintAdded: (listener: () => void) => () => void
  private unsubscribeHintAdded: (() => void) | undefined = undefined

  constructor(options: PendingReceiveHintPollerOptions) {
    this.hintStore = options.store
    this.node = options.node
    this.verifier = options.verifier
    this.transactionStore = options.transactionStore
    this.tracker = options.tracker
    this.onPromoted = options.onPromoted
    this.pollIntervalMs = options.pollIntervalMs ?? PENDING_HINT_POLL_INTERVAL_MS
    this.scheduler = options.scheduler ?? {
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    }
    this.now = options.now ?? Date.now
    this.subscribeHintAdded =
      options.subscribeHintAdded ??
      ((listener) => {
        globalEventEmitter.onPendingHintAdded(listener)
        return () => globalEventEmitter.offPendingHintAdded(listener)
      })

    this.loop = new PendingCoordinationLoop<
      PendingReceiveHintRecord,
      PendingHintDiscardReason
    >({
      attempt: (record) => this.attemptVerify(record),
      operations: {
        isExpired: (record, now) => record.expiresAt <= now,
        attemptsOf: (record) => record.retryCount,
        getKey: (record) =>
          makeHintKey(record.networkId, record.accountAddress, record.txHash),
        markDone: this.markDone,
        markGaveUp: this.markGaveUp,
        markRetryError: this.markRetryError,
        markRetryCheckBack: this.markRetryCheckBack,
      },
      // No out-of-band terminal oracle — `dropped` is handled inline in the
      // attempt callback. Only the primitive's own checks need reasons.
      reasons: { expired: "expired", exhausted: "claim_invalid" },
      retryLimit: PENDING_HINT_VERIFIER_RETRY_LIMIT,
      now: this.now,
      label: STORE_LABEL,
    })
  }

  // Adapter methods for the loop's `OperationsAdapter`. Arrow form binds
  // `this` automatically. Multi-store logic stays in `attemptVerify`.

  private markDone = async (record: PendingReceiveHintRecord): Promise<void> => {
    const promoted = await this.hintStore.markPromoted(
      record.txHash,
      record.accountAddress,
      record.networkId,
    )
    // Fire AFTER markPromoted so subscribers observe status='promoted'.
    if (promoted && this.onPromoted) {
      try {
        this.onPromoted(promoted)
      } catch (cbErr) {
        logger.warn("[PendingReceiveHintPoller] onPromoted callback error:", cbErr)
      }
    }
  }

  private markGaveUp = async (
    record: PendingReceiveHintRecord,
    reason: PendingHintDiscardReason,
  ): Promise<void> => {
    await this.hintStore.markDiscarded(
      record.txHash,
      record.accountAddress,
      record.networkId,
      reason,
    )
  }

  // Verifier-false: bump retryCount + stamp lastCheckedAt. `lastCheckError`
  // is patched inline in the transient-error branches of `attemptVerify`.
  private markRetryError = async (
    record: PendingReceiveHintRecord,
    _error: string | undefined,
  ): Promise<void> => {
    await this.hintStore.applyPatch(
      record.txHash,
      record.accountAddress,
      record.networkId,
      {
        retryCount: record.retryCount + 1,
        lastCheckedAt: this.now(),
      },
    )
  }

  // Stamp lastCheckedAt only. Does NOT bump retryCount — "world not ready"
  // outcomes shouldn't burn the verifier retry budget.
  private markRetryCheckBack = async (
    record: PendingReceiveHintRecord,
  ): Promise<void> => {
    await this.hintStore.applyPatch(
      record.txHash,
      record.accountAddress,
      record.networkId,
      { lastCheckedAt: this.now() },
    )
  }

  // --------------------------------------------------------------------------
  // Public API
  // --------------------------------------------------------------------------

  async start(context: PendingReceiveHintPollerContext): Promise<void> {
    // Switching context: tear down before standing up.
    if (this.running) {
      this.stop()
    }
    this.activeContext = context
    this.running = true
    // Wake on newly-written hints so a deferred receive added while the poller
    // is idle gets processed immediately, not on the next foreground/restart.
    // `tickNow` is a no-op when not running, so a stray event after stop() is
    // harmless. The unsubscribe is cleared in stop().
    this.unsubscribeHintAdded = this.subscribeHintAdded(() => {
      void this.tickNow()
    })
    await this.tickNow()
  }

  stop(): void {
    this.running = false
    this.activeContext = undefined
    this.clearTimer()
    this.unsubscribeHintAdded?.()
    this.unsubscribeHintAdded = undefined
  }

  async tickNow(): Promise<void> {
    if (!this.running || !this.activeContext) return
    if (this.tickInFlight) return

    this.tickInFlight = true
    this.clearTimer()
    try {
      const ctx = this.activeContext
      const records = this.hintStore.listPending(ctx.accountAddress, ctx.networkId)
      await this.loop.processBatch(records, {
        // Cancel mid-batch on stop or account/network switch.
        isCancelled: () => !this.running || this.activeContext !== ctx,
      })

      if (!this.running || this.activeContext !== ctx) return
      const after = this.hintStore.listPending(ctx.accountAddress, ctx.networkId)
      if (after.length > 0) {
        this.scheduleNextTick()
      }
    } finally {
      this.tickInFlight = false
    }
  }

  // Per-record attempt. Outcomes:
  //   - receipt fetch / verifier / commit throws → retry-check-back (transient,
  //     does not burn retry budget; lastCheckError patched inline)
  //   - receipt.status === dropped               → gave-up: "dropped"
  //   - receipt.blockNumber unset                → retry-check-back
  //   - verifier ok=false                        → retry-error (counted)
  //   - verifier ok=true + commit ok             → done

  private async attemptVerify(
    record: PendingReceiveHintRecord,
  ): Promise<AttemptOutcome<PendingHintDiscardReason>> {
    // 1. Receipt fetch.
    let receipt: TxReceiptLike
    try {
      receipt = await this.node.getTxReceipt(record.txHash)
    } catch (err) {
      // Transient node error — stay pending, persist for telemetry.
      await this.hintStore.applyPatch(
        record.txHash,
        record.accountAddress,
        record.networkId,
        { lastCheckError: getErrorMessage(err) },
      )
      return { kind: "retry-check-back" }
    }

    // 2. DROPPED is terminal — no verifier call.
    if (receipt.status === "dropped") {
      return { kind: "gave-up", reason: "dropped" }
    }

    // 3. Still in mempool.
    if (receipt.blockNumber === undefined) {
      return { kind: "retry-check-back" }
    }

    // 4. Mined — re-run the verifier with the receipt-derived block.
    const claims: TransferEventClaimsEnvelope = {
      ...record.claims,
      blockNumber: receipt.blockNumber,
    }
    let verifierResult: Awaited<ReturnType<ITokenTransferVerifier["verify"]>>
    try {
      verifierResult = await this.verifier.verify(claims)
    } catch (err) {
      // Verifier throws are transient — persist error, stay pending.
      // Verifier ok=false (below) is the bounded-retry path.
      await this.hintStore.applyPatch(
        record.txHash,
        record.accountAddress,
        record.networkId,
        { lastCheckError: getErrorMessage(err) },
      )
      return { kind: "retry-check-back" }
    }

    if (!verifierResult.ok) {
      // Bounded retry — exhaustion → `claim_invalid` via the primitive.
      return { kind: "retry-error" }
    }

    // 5. Commit. Treat write throws as transient: stay pending, do not promote.
    try {
      await this.transactionStore.addIncomingTokenTransaction({
        txHash: record.txHash,
        from: record.senderTag,
        senderL2Address: verifierResult.event.from,
        to: record.accountAddress,
        token: buildTokenFromHint(record),
        timestamp: record.receivedAt,
        memo: record.memo,
        xmtpMessageId: record.xmtpMessageId,
        blockNumber: receipt.blockNumber,
      })
    } catch (err) {
      await this.hintStore.applyPatch(
        record.txHash,
        record.accountAddress,
        record.networkId,
        { lastCheckError: getErrorMessage(err) },
      )
      return { kind: "retry-check-back" }
    }

    // AE4: promoted rows join the reorg watch set anchored at the promoting
    // receipt's block (the receipt surface carries no blockHash; the tracker's
    // first re-check fills it).
    ;(this.tracker ?? ConfirmationTracker.get()).track(record.txHash, {
      blockNumber: receipt.blockNumber,
    })

    return { kind: "done" }
  }

  // --------------------------------------------------------------------------
  // Scheduling
  // --------------------------------------------------------------------------

  private scheduleNextTick(): void {
    if (!this.running) return
    if (this.timer) return
    this.timer = this.scheduler.setTimeout(() => {
      this.timer = undefined
      void this.tickNow()
    }, this.pollIntervalMs)
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      this.scheduler.clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}

// ============================================================================
// Helpers
// ============================================================================

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === "string") return err
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}

/**
 * Symbol/decimals come from the hint (captured at receive time from the
 * XMTP envelope), not the verifier. The display amount loses precision
 * past 2^53 — `claims.amount` is the audit-trail source of truth.
 */
function buildTokenFromHint(record: PendingReceiveHintRecord): NewIncomingTokenTx["token"] {
  const symbol = (record.tokenSymbol?.trim() || "?") as string
  const decimals = record.tokenDecimals ?? 0
  const display = rawToDisplay(record.claims.amount, decimals)
  return {
    address: record.tokenAddress,
    name: symbol,
    symbol,
    decimals,
    logo: "",
    amount: display,
    price: 0,
  }
}

function rawToDisplay(rawAmount: string, decimals: number): number {
  let raw: bigint
  try {
    raw = BigInt(rawAmount)
  } catch {
    return 0
  }
  if (decimals <= 0) return Number(raw)
  const divisor = 10n ** BigInt(decimals)
  const whole = raw / divisor
  const remainder = raw % divisor
  return Number(whole) + Number(remainder) / Number(divisor)
}
