/**
 * WithdrawEventScanner — rebuilds `WithdrawalRecord`s from the account's own `Withdraw` events.
 *
 * A withdrawal record otherwise lives only in local storage: a second device on the same secret,
 * or a reinstall, has no history and cannot recover a stuck swap escrow. The oxide token delivers a
 * `Withdraw` event to the withdrawer, so a PXE sync carries every withdrawal the account made.
 * This scanner writes a record for each event the store does not already hold, in the post-burn
 * phase, and `WithdrawalTrackingService` drives it from there like a locally created one.
 *
 * A direct withdrawal needs nothing but the tx hash: the tracker re-derives the rest from the
 * published withdrawal log. A swap withdrawal's meta carries the escrow args the chain does not
 * record; the recovery address is re-derived from the master secret, and the decoded meta is
 * proven by predicting the escrow against the event's own `l1_recipient` — a mismatch drops the
 * event. A locked secret defers swap events to a later tick; direct ones still land.
 *
 * Scan mechanics (cursor, chunks, reorg margin, PXE anchor, backoff, idle) mirror
 * `TransferEventScanner`.
 */

import { DEFAULT_DECIMALS, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import {
  swapRouteForOutput,
  type ScannedWithdrawEvent,
  type SwapWithdrawMeta,
  type WithdrawEventSource,
} from "@obsidion/sdk"
import { predictSwapEscrowAddressLocally } from "@oxide/l1-contracts"
import { type Address, formatUnits } from "viem"
import type { IStorageAdapter } from "../../storages/adapter"
import { deriveSwapEscrowRecoveryKey, type FieldLike } from "../../../oxide/oxideAccountKeys"
import { encodeSwapNonceIndex } from "./swapEscrowArgs"
import { WithdrawalStorage, newWithdrawalLocalId } from "./WithdrawalStorage"
import type { WithdrawalDeployment, WithdrawalRecord } from "./types"
import { logger } from "src/utils/logger"

export type { ScannedWithdrawEvent, WithdrawEventSource }

const LOG_PREFIX = "[WithdrawEventScanner]"
export const WITHDRAW_SCAN_POLL_INTERVAL_MS = 5_000
export const WITHDRAW_SCAN_REORG_MARGIN = 64
export const WITHDRAW_SCAN_MAX_BLOCKS_PER_TICK = 10_000
export const WITHDRAW_SCAN_SOURCE_TIMEOUT_MS = 30_000
const MAX_BACKOFF_MS = 60_000
const CURSOR_STORAGE_KEY = "@obsidion/withdraw-scan/cursor/v1"
const IDLE_TICKS_PER_FULL_PASS = 12

export interface WithdrawScanContext {
  accountAddress: string
  networkId: string
}

export interface WithdrawEventScannerOptions {
  source: WithdrawEventSource
  /** Cursor persistence. */
  storage: IStorageAdapter
  store: WithdrawalStorage
  tokenSymbol: string
  /** The unlocked master secret; `undefined` defers swap events until it is available. */
  masterSecret: () => Promise<FieldLike | undefined>
  /** Stamped on rebuilt records; the live deployment when the burn's is unknown. */
  deployment?: () => Promise<WithdrawalDeployment | undefined>
  /** Arms the tracker for a rebuilt record. */
  onRebuilt?: (record: WithdrawalRecord) => Promise<void>
  pollIntervalMs?: number
  sourceTimeoutMs?: number
  scheduler?: {
    setTimeout: (cb: () => void, ms: number) => unknown
    clearTimeout: (handle: unknown) => void
  }
  now?: () => number
}

export class WithdrawEventScanner {
  private readonly opts: WithdrawEventScannerOptions
  private readonly pollIntervalMs: number
  private readonly sourceTimeoutMs: number
  private readonly scheduler: NonNullable<WithdrawEventScannerOptions["scheduler"]>
  private readonly now: () => number
  private context: WithdrawScanContext | undefined
  private running = false
  private tickInFlight = false
  private consecutiveFailures = 0
  private timer: unknown
  private lastScannedHead: number | undefined
  private idleTicks = 0

  constructor(options: WithdrawEventScannerOptions) {
    this.opts = options
    this.pollIntervalMs = options.pollIntervalMs ?? WITHDRAW_SCAN_POLL_INTERVAL_MS
    this.sourceTimeoutMs = options.sourceTimeoutMs ?? WITHDRAW_SCAN_SOURCE_TIMEOUT_MS
    this.scheduler = options.scheduler ?? {
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    }
    this.now = options.now ?? Date.now
  }

  async start(context: WithdrawScanContext): Promise<void> {
    if (this.running) this.stop()
    this.context = context
    this.running = true
    await this.tickNow()
  }

  stop(): void {
    this.running = false
    this.context = undefined
    this.clearTimer()
  }

  /** Scan once now, always a full pass; coalesces with an in-flight tick. */
  async tickNow(): Promise<void> {
    this.idleTicks = IDLE_TICKS_PER_FULL_PASS
    return this.runTick()
  }

  private async runTick(): Promise<void> {
    if (!this.running || !this.context || this.tickInFlight) return
    this.tickInFlight = true
    this.clearTimer()
    const ctx = this.context
    let ok = false
    try {
      ok = await this.scan(ctx)
    } catch (err) {
      logger.warn(`${LOG_PREFIX} scan failed:`, err)
    } finally {
      this.tickInFlight = false
      this.consecutiveFailures = ok ? 0 : this.consecutiveFailures + 1
      if (this.running && this.context !== undefined) {
        this.timer = this.scheduler.setTimeout(() => void this.runTick(), this.nextDelayMs())
      }
    }
  }

  private nextDelayMs(): number {
    if (this.consecutiveFailures === 0) return this.pollIntervalMs
    return Math.min(this.pollIntervalMs * 2 ** this.consecutiveFailures, MAX_BACKOFF_MS)
  }

  /** True when every chunk up to head completed. */
  private async scan(ctx: WithdrawScanContext): Promise<boolean> {
    const head = await this.bounded(this.opts.source.headBlock(), "headBlock")
    let cursor = await this.loadCursor(ctx)
    if (cursor !== undefined && head < cursor) {
      logger.warn(`${LOG_PREFIX} head ${head} regressed below cursor ${cursor}; rewinding`)
      await this.saveCursor(ctx, head)
      cursor = head
    }
    let anchor = await this.readAnchor(head)
    if (cursor !== undefined && anchor < cursor) {
      logger.warn(`${LOG_PREFIX} anchor ${anchor} below cursor ${cursor}; rewinding`)
      await this.saveCursor(ctx, anchor)
      cursor = anchor
    }

    let from = Math.max(1, Math.min(cursor ?? 1, head) - WITHDRAW_SCAN_REORG_MARGIN)
    if (head < from) return true
    if (head === this.lastScannedHead && this.idleTicks < IDLE_TICKS_PER_FULL_PASS) {
      this.idleTicks++
      return true
    }
    this.idleTicks = 0

    while (from <= head) {
      if (!this.running || this.context !== ctx) return true
      const chunkEnd = Math.min(from + WITHDRAW_SCAN_MAX_BLOCKS_PER_TICK - 1, head)
      const complete = await this.scanChunk(ctx, from, chunkEnd)
      if (!this.running || this.context !== ctx) return true
      if (!complete) return false
      const scannedTo = Math.min(chunkEnd, anchor)
      if (scannedTo >= from) await this.saveCursor(ctx, scannedTo)
      if (anchor < chunkEnd) return true
      from = chunkEnd + 1
      anchor = await this.readAnchor(head)
    }
    this.lastScannedHead = head
    return true
  }

  private readAnchor(head: number): Promise<number> {
    if (!this.opts.source.anchorBlock) return Promise.resolve(head)
    return this.bounded(this.opts.source.anchorBlock(), "anchorBlock")
  }

  private async scanChunk(ctx: WithdrawScanContext, from: number, to: number): Promise<boolean> {
    const events = await this.bounded(this.opts.source.listOwn(from, to + 1), "listOwn")
    let complete = true
    for (const event of events) {
      if (!this.running || this.context !== ctx) return false
      if (event.from.toLowerCase() !== ctx.accountAddress.toLowerCase()) continue
      try {
        await this.ingest(event, ctx)
      } catch (err) {
        // Hold the cursor; the next tick retries the chunk.
        complete = false
        logger.warn(`${LOG_PREFIX} ingest deferred for ${event.txHash}:`, err)
      }
    }
    return complete
  }

  private async ingest(event: ScannedWithdrawEvent, ctx: WithdrawScanContext): Promise<void> {
    await this.opts.store.load()
    if (this.opts.store.getByL2TxHash(event.txHash)) return

    const swap = event.meta.kind === "swap" ? await this.swapFields(event, event.meta) : undefined
    if (event.meta.kind === "swap" && !swap) return // meta does not reproduce the escrow: dropped

    const timestamp =
      (await this.bounded(
        Promise.resolve(this.opts.source.blockTimestampMs?.(event.blockNumber)),
        "blockTimestampMs",
      )) ?? this.now()
    const deployment = await this.opts.deployment?.()
    if (!this.running || this.context !== ctx) return
    if (this.opts.store.getByL2TxHash(event.txHash)) return

    const rawAmount = BigInt(event.amount)
    const record = await this.opts.store.create({
      localId: newWithdrawalLocalId(),
      recipient: swap?.recipient ?? (event.l1Recipient as Address),
      recipientProvenance: "saved-recipient",
      amount: formatUnits(rawAmount - WITHDRAW_PROCESSOR_TIP, DEFAULT_DECIMALS),
      rawAmount: rawAmount.toString(),
      processorTip: WITHDRAW_PROCESSOR_TIP.toString(),
      tokenSymbol: this.opts.tokenSymbol,
      l2TxHash: event.txHash as WithdrawalRecord["l2TxHash"],
      blockNumber: event.blockNumber,
      networkId: ctx.networkId,
      phase: "l2_mined",
      startTime: timestamp,
      deployment,
      ...(swap ?? {}),
    })
    logger.log(`${LOG_PREFIX} rebuilt ${swap ? "swap" : "direct"} withdrawal ${event.txHash}`)
    await this.opts.onRebuilt?.(record)
  }

  /**
   * The swap fields a record needs, or undefined when the meta does not reproduce the escrow the
   * burn paid. Throws while the secret is locked so the event is deferred, not dropped.
   */
  private async swapFields(
    event: ScannedWithdrawEvent,
    meta: SwapWithdrawMeta,
  ): Promise<Partial<WithdrawalRecord> | undefined> {
    const secret = await this.opts.masterSecret()
    if (!secret) throw new Error("master secret locked")
    const nonce = encodeSwapNonceIndex(meta.nonceIndex)
    const recoveryAddress = deriveSwapEscrowRecoveryKey(secret, nonce).address
    const escrow = predictSwapEscrowAddressLocally(meta.factory, {
      route: swapRouteForOutput(meta.output),
      recipient: meta.recipient,
      recoveryAddress,
      relayerTip: meta.relayerTip,
      nonce,
    })
    if (escrow.toLowerCase() !== event.l1Recipient.toLowerCase()) {
      logger.warn(
        `${LOG_PREFIX} swap meta of ${event.txHash} does not reproduce its escrow; dropped`,
      )
      return undefined
    }
    return {
      recipient: meta.recipient,
      swapOutput: meta.output,
      swapEscrow: escrow,
      swapNonce: nonce,
      swapRecoveryAddress: recoveryAddress,
      swapEscrowFactory: meta.factory,
      swapRelayerTip: meta.relayerTip.toString(),
    }
  }

  private bounded<T>(promise: Promise<T>, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${this.sourceTimeoutMs}ms`)),
        this.sourceTimeoutMs,
      )
      promise.then(
        (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        (err) => {
          clearTimeout(timer)
          reject(err)
        },
      )
    })
  }

  private cursorKey(ctx: WithdrawScanContext): string {
    return `${CURSOR_STORAGE_KEY}/${ctx.networkId}/${ctx.accountAddress.toLowerCase()}`
  }

  private async loadCursor(ctx: WithdrawScanContext): Promise<number | undefined> {
    const raw = await this.opts.storage.getItem(this.cursorKey(ctx))
    const n = raw === null ? NaN : Number(raw)
    return Number.isFinite(n) && n > 0 ? n : undefined
  }

  private async saveCursor(ctx: WithdrawScanContext, head: number): Promise<void> {
    await this.opts.storage.setItem(this.cursorKey(ctx), String(head))
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      this.scheduler.clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}
