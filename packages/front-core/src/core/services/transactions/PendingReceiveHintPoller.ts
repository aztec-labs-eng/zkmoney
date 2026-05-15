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
 *   - verifier.verify({ ok: true })     → addIncomingTokenTransaction + markPromoted
 *   - verifier.verify({ ok: false })    → retryCount++; if cap exhausted →
 *                                          markDiscarded('claim_invalid')
 *
 * Lifecycle mirrors `XmtpInboxReceiverDriver`:
 *   - `start({ account, network })` sets active context + runs an immediate tick.
 *   - `stop()` clears the timer + context.
 *   - Account/network switch = `stop()` then `start(newContext)`.
 *   - Concurrent `tickNow` calls coalesce via the `tickInFlight` guard.
 */

import type {
  ITokenTransferVerifier,
  NewIncomingTokenTx,
  TransferEventClaimsEnvelope,
} from "../../../xmtp/receiverTypes"
import type { TokenTransaction } from "../../../types/transactions"
import type { NodeLike, TxReceiptLike } from "./nodeLike"
import type { PendingReceiveHintStore } from "./PendingReceiveHintStore"
import {
  PENDING_HINT_POLL_INTERVAL_MS,
  PENDING_HINT_VERIFIER_RETRY_LIMIT,
  type PendingReceiveHintRecord,
} from "./types"

export interface PendingReceiveHintPollerContext {
  accountAddress: string
  networkId: string
}

export interface PendingReceiveHintPollerTransactionStore {
  addIncomingTokenTransaction(
    input: NewIncomingTokenTx,
  ): Promise<{ tx: TokenTransaction; inserted: boolean }>
}

export interface PendingReceiveHintPollerOptions {
  store: PendingReceiveHintStore
  node: NodeLike
  verifier: ITokenTransferVerifier
  transactionStore: PendingReceiveHintPollerTransactionStore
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
}

export class PendingReceiveHintPoller {
  private store: PendingReceiveHintStore
  private node: NodeLike
  private verifier: ITokenTransferVerifier
  private transactionStore: PendingReceiveHintPollerTransactionStore
  private onPromoted?: (record: PendingReceiveHintRecord) => void
  private pollIntervalMs: number
  private scheduler: NonNullable<PendingReceiveHintPollerOptions["scheduler"]>
  private now: () => number

  private activeContext: PendingReceiveHintPollerContext | undefined = undefined
  private running = false
  private tickInFlight = false
  private timer: unknown = undefined

  constructor(options: PendingReceiveHintPollerOptions) {
    this.store = options.store
    this.node = options.node
    this.verifier = options.verifier
    this.transactionStore = options.transactionStore
    this.onPromoted = options.onPromoted
    this.pollIntervalMs = options.pollIntervalMs ?? PENDING_HINT_POLL_INTERVAL_MS
    this.scheduler = options.scheduler ?? {
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    }
    this.now = options.now ?? Date.now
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
    await this.tickNow()
  }

  stop(): void {
    this.running = false
    this.activeContext = undefined
    this.clearTimer()
  }

  async tickNow(): Promise<void> {
    if (!this.running || !this.activeContext) return
    if (this.tickInFlight) return

    this.tickInFlight = true
    this.clearTimer()
    try {
      const ctx = this.activeContext
      const records = this.store.listPending(ctx.accountAddress, ctx.networkId)
      for (const record of records) {
        if (!this.running || this.activeContext !== ctx) return
        await this.processRecord(record)
      }

      if (!this.running || this.activeContext !== ctx) return
      const after = this.store.listPending(ctx.accountAddress, ctx.networkId)
      if (after.length > 0) {
        this.scheduleNextTick()
      }
    } finally {
      this.tickInFlight = false
    }
  }

  // --------------------------------------------------------------------------
  // Per-record processing
  // --------------------------------------------------------------------------

  private async processRecord(record: PendingReceiveHintRecord): Promise<void> {
    const now = this.now()

    // 1. TTL check (independent of any node call).
    if (record.expiresAt <= now) {
      await this.store.markDiscarded(
        record.txHash,
        record.accountAddress,
        record.networkId,
        "expired",
      )
      return
    }

    // 2. Receipt fetch.
    let receipt: TxReceiptLike
    try {
      receipt = await this.node.getTxReceipt(record.txHash)
    } catch (err) {
      await this.store.applyPatch(record.txHash, record.accountAddress, record.networkId, {
        lastCheckedAt: now,
        lastCheckError: getErrorMessage(err),
      })
      return
    }

    // 3. DROPPED is terminal — no verifier call.
    if (receipt.status === "dropped") {
      await this.store.markDiscarded(
        record.txHash,
        record.accountAddress,
        record.networkId,
        "dropped",
      )
      return
    }

    // 4. Receipt without a block number — still in mempool / proposed-only.
    if (receipt.blockNumber === undefined) {
      await this.store.applyPatch(record.txHash, record.accountAddress, record.networkId, {
        lastCheckedAt: now,
      })
      return
    }

    // 5. Receipt is mined — re-run the verifier with the receipt-derived block.
    const hintPayload = {
      ...record.hintPayload,
      blockNumber: receipt.blockNumber,
    }
    const claims: TransferEventClaimsEnvelope = {
      ...record.claims,
      blockNumber: receipt.blockNumber,
    }
    let verifierResult: Awaited<ReturnType<ITokenTransferVerifier["verify"]>>
    try {
      verifierResult = await this.verifier.verify(hintPayload, claims)
    } catch (err) {
      // Verifier throws are treated as transient like a receipt-fetch failure:
      // record the error, stay pending, retry on the next tick. (Verifier-false
      // results are the bounded-retry path below.)
      await this.store.applyPatch(record.txHash, record.accountAddress, record.networkId, {
        lastCheckedAt: now,
        lastCheckError: getErrorMessage(err),
      })
      return
    }

    if (verifierResult.ok) {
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
        })
      } catch (err) {
        // Treat write-failure as transient: do NOT promote, retry next tick.
        await this.store.applyPatch(record.txHash, record.accountAddress, record.networkId, {
          lastCheckedAt: now,
          lastCheckError: getErrorMessage(err),
        })
        return
      }
      const promoted = await this.store.markPromoted(
        record.txHash,
        record.accountAddress,
        record.networkId,
      )
      if (promoted && this.onPromoted) {
        try {
          this.onPromoted(promoted)
        } catch (cbErr) {
          console.warn("[PendingReceiveHintPoller] onPromoted callback error:", cbErr)
        }
      }
      return
    }

    // Verifier returned ok:false — bounded retry.
    const nextRetryCount = record.retryCount + 1
    if (nextRetryCount >= PENDING_HINT_VERIFIER_RETRY_LIMIT) {
      await this.store.markDiscarded(
        record.txHash,
        record.accountAddress,
        record.networkId,
        "claim_invalid",
      )
      return
    }
    await this.store.applyPatch(record.txHash, record.accountAddress, record.networkId, {
      retryCount: nextRetryCount,
      lastCheckedAt: now,
    })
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
 * Build the `TokenInTxService` row for the store from the persisted hint.
 *
 * Symbol / decimals are NOT on the verifier envelopes — they were captured
 * at receive time from the XMTP `AztecSendTransferContent` and persisted
 * onto the hint record. Falls back to `"?"` / `0` if absent (pre-existing
 * records / synthetic tests).
 *
 * The raw verifier-attested amount string is converted to a display number
 * to match the existing `TransferReceiver.buildTokenInTxService` convention.
 * Precision past 2^53 is lost — the verifier's `claims.amount` string is
 * the source of truth for audit trails.
 */
function buildTokenFromHint(record: PendingReceiveHintRecord): NewIncomingTokenTx["token"] {
  const symbol = (record.tokenSymbol?.trim() || "?") as string
  const decimals = record.tokenDecimals ?? 0
  const display = rawToDisplay(record.claims.amount, decimals)
  return {
    address: record.hintPayload.contractAddress,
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
