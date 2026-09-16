/**
 * WalletSyncCoordinator — the one owner of the wallet's chain view. It drives the
 * `TransferEventScanner` (the only loop that syncs PXE) and, on every synced tick, reads the
 * private balance at the same anchor and writes it to `BalanceStorage`. The UI renders from that
 * store; nothing else in the app syncs PXE to read a balance.
 *
 * Every "refresh now" in the app funnels into `tickNow`: pull-to-refresh and `loadAssets` through
 * the static `refresh()`, a send or withdrawal terminalising through the store watches below. The
 * watches diff terminal keys so pending-row progress writes never trigger a sync, and skip receive
 * rows because those are written by the tick itself.
 *
 * It also reconciles each synced chunk: the balance change between the previous anchor and this
 * one must be at least what the chunk's Transfer events and mined withdrawals imply. PXE drops a
 * note whose signer the token has not approved without any prod-level trace, and the Transfer event
 * still arrives, so a short balance is the only signal. `actual < expected` flags every send and
 * receive of the window `noteDropped` and emits `syncIntegrity`. The rule is fail-safe: a missed
 * drop is acceptable, a false alarm is not, so the check is skipped whenever the window cannot be
 * accounted for exactly (first chunk after start, PXE rebuild, chunk short of the anchor, a
 * withdrawal in flight without a block).
 *
 * Balance movements with no Transfer event, and how the check treats them:
 *   - `withdraw` burn (also swap-on-withdraw): debit of the gross `rawAmount`; subtracted from
 *     `expected` when the record's `blockNumber` is inside the window.
 *   - Deposit consumption: `balance_of` counts stored unspent deposits, so `store_deposit` is a
 *     credit at store time and spending one later nets to the Transfer it funds. Credits pass.
 *   - Paylink escrow funding: the escrow pulls a token `transfer` from the creator; a send event.
 *   - Paylink claim and refund: the escrow `transfer`s to the claimant or back to the creator; a
 *     receive event on the receiving side, nothing on the other.
 *   - Paylink `claim_to_l1`: the escrow burns its own balance; the user's balance is untouched.
 *   - Fees: every payment method (ObsidionFPC, ClaimFPC, PasswordFPC, SponsorFPC) settles in fee
 *     juice; no path debits the oxide token for a fee.
 */

import { type ScannedTransferEvent, type WalletSyncSource, TokenActionEnum } from "@obsidion/sdk"
import type { Transaction } from "../../../types/transactions"
import { WITHDRAWAL_TERMINAL_PHASES, type WithdrawalRecord } from "../bridge/types"
import { globalEventEmitter } from "../GlobalEventEmitter"
import {
  TransferEventScanner,
  type ScannedChunkRange,
  type TransferEventScannerOptions,
  type TransferScanContext,
} from "./TransferEventScanner"
import { logger } from "src/utils/logger"

const LOG_PREFIX = "[WalletSyncCoordinator]"
/** Collapses race terminalisations (original + replacement leg) into one refresh. */
const REFRESH_DEBOUNCE_MS = 500
/** Longest a `refresh()` issued before any coordinator started will wait for one. */
const REFRESH_WAIT_MS = 60_000

export interface WalletSyncCoordinatorOptions
  extends Omit<TransferEventScannerOptions, "onSynced"> {
  source: WalletSyncSource
  balance: {
    store: {
      updateBalance(scope: string, token: string, balance: bigint, anchor?: number): Promise<void>
    }
    scope: string
    tokenAddress: string
  }
  /** Terminal send rows trigger a refresh. */
  transactions?: { getTransactions(): Promise<Transaction[]> }
  /** Withdrawals live in their own store; a record leaving `submitting` triggers a refresh. */
  withdrawals?: {
    list(): readonly WithdrawalRecord[]
    onListChanged(listener: (records: readonly WithdrawalRecord[]) => void): () => void
  }
}

export class WalletSyncCoordinator {
  // ponytail: one active coordinator per process (one wallet at a time); key by account if that changes
  private static active: WalletSyncCoordinator | null = null
  private static pending: { promise: Promise<void>; settle: () => void } | null = null

  /**
   * Sync now through the running coordinator. With none mounted yet (cold start, mount still
   * building) the promise settles after the next `start()` completes its first tick, or after
   * `REFRESH_WAIT_MS` so a caller's spinner can never hang on a coordinator that never comes.
   */
  static refresh(): Promise<void> {
    if (WalletSyncCoordinator.active) return WalletSyncCoordinator.active.tickNow()
    if (!WalletSyncCoordinator.pending) {
      let resolve!: () => void
      const promise = new Promise<void>((r) => (resolve = r))
      const timer = setTimeout(() => WalletSyncCoordinator.settlePending(), REFRESH_WAIT_MS)
      WalletSyncCoordinator.pending = {
        promise,
        settle: () => {
          clearTimeout(timer)
          resolve()
        },
      }
    }
    return WalletSyncCoordinator.pending.promise
  }

  private static settlePending(): void {
    const pending = WalletSyncCoordinator.pending
    WalletSyncCoordinator.pending = null
    pending?.settle()
  }

  private readonly opts: WalletSyncCoordinatorOptions
  private readonly scanner: TransferEventScanner
  private seenTerminal: Set<string> | null = null
  private seenAdvanced: Set<string> | null = null
  private debounce: ReturnType<typeof setTimeout> | null = null
  private unsubscribe: (() => void)[] = []
  private generation = 0
  /** Last reconciled snapshot; null until the first chunk after `start()` baselines it. */
  private baseline: { anchor: number; balance: bigint } | null = null
  private context: TransferScanContext | null = null

  constructor(options: WalletSyncCoordinatorOptions) {
    const { balance, transactions, withdrawals, ...scannerOptions } = options
    this.opts = options
    this.scanner = new TransferEventScanner({
      ...scannerOptions,
      onSynced: async (anchor, value, events, chunk) => {
        if (value === undefined) throw new Error("Wallet snapshot omitted its balance")
        await balance.store.updateBalance(balance.scope, balance.tokenAddress, value, anchor)
        await this.reconcile(anchor, value, events ?? [], chunk)
      },
    })
  }

  async start(context: TransferScanContext): Promise<void> {
    this.stop()
    this.context = context
    const generation = this.generation
    if (this.opts.transactions) {
      const onTransactionsUpdated = () => void this.checkTransactions()
      globalEventEmitter.onTransactionsUpdated(onTransactionsUpdated)
      this.unsubscribe.push(() => globalEventEmitter.offTransactionsUpdated(onTransactionsUpdated))
      await this.checkTransactions() // baseline; never refreshes
      if (generation !== this.generation) return
    }
    if (this.opts.withdrawals) {
      this.seenAdvanced = advancedKeys(this.opts.withdrawals.list())
      this.unsubscribe.push(
        this.opts.withdrawals.onListChanged((records) =>
          this.diff("seenAdvanced", advancedKeys(records)),
        ),
      )
    }
    try {
      const started = this.scanner.start(context)
      WalletSyncCoordinator.active = this
      await started
    } finally {
      if (generation === this.generation) WalletSyncCoordinator.settlePending()
    }
  }

  stop(): void {
    this.generation++
    this.scanner.stop()
    for (const off of this.unsubscribe.splice(0)) off()
    this.seenTerminal = null
    this.seenAdvanced = null
    this.baseline = null
    this.context = null
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = null
    if (WalletSyncCoordinator.active === this) WalletSyncCoordinator.active = null
  }

  tickNow(): Promise<void> {
    return this.scanner.tickNow()
  }

  private async checkTransactions(): Promise<void> {
    const generation = this.generation
    let txs: Transaction[]
    try {
      txs = await this.opts.transactions!.getTransactions()
    } catch {
      return
    }
    if (generation !== this.generation) return
    this.diff("seenTerminal", terminalKeys(txs))
  }

  /** Refreshes when `current` holds a key the previous snapshot lacked; the first call only baselines. */
  private diff(field: "seenTerminal" | "seenAdvanced", current: Set<string>): void {
    const previous = this[field]
    this[field] = current
    if (!previous) return
    for (const key of current) {
      if (!previous.has(key)) return this.scheduleRefresh()
    }
  }

  /**
   * Compares the balance change since the last anchor with what the window's events imply. Only
   * the events in `(previous.anchor, anchor]` count: each tick rescans the reorg margin, so older
   * events in the chunk were already reconciled. The baseline only advances once a mismatch has
   * been persisted, so a failed flag write is retried by the next pass instead of lost.
   */
  private async reconcile(
    anchor: number,
    balance: bigint,
    events: ScannedTransferEvent[],
    chunk: ScannedChunkRange | undefined,
  ): Promise<void> {
    const previous = this.baseline
    const next = { anchor, balance }
    if (!previous || anchor <= previous.anchor) {
      // First chunk, a rebuilt PXE (anchor moved back), or a chunk of the same snapshot.
      if (!previous || anchor < previous.anchor) this.baseline = next
      return
    }
    const window = this.accountWindow(previous.anchor, anchor, events, chunk)
    if (!window) {
      this.baseline = next
      return
    }
    const actual = balance - previous.balance
    if (actual >= window.expected || window.txHashes.length === 0) {
      if (actual < window.expected) {
        logger.warn(`${LOG_PREFIX} balance moved without transfer events`, {
          anchor,
          expected: window.expected.toString(),
          actual: actual.toString(),
        })
      }
      this.baseline = next
      return
    }
    await this.opts.transactionStore.markNoteDropped?.(window.txHashes)
    this.baseline = next
    const detail = { anchor, expected: window.expected, actual, txHashes: window.txHashes }
    logger.warn(`${LOG_PREFIX} notes dropped in synced chunk`, {
      anchor,
      expected: detail.expected.toString(),
      actual: detail.actual.toString(),
      txHashes: detail.txHashes,
    })
    globalEventEmitter.emitSyncIntegrity(detail)
  }

  /**
   * The exact movement the window `(from, to]` should have produced, or null when it cannot be
   * known: the chunk stops short of the anchor, or a withdrawal is mined without its block yet.
   */
  private accountWindow(
    from: number,
    to: number,
    events: ScannedTransferEvent[],
    chunk: ScannedChunkRange | undefined,
  ): { expected: bigint; txHashes: string[] } | null {
    const ctx = this.context
    const withdrawals = this.opts.withdrawals
    if (!ctx || !withdrawals || !chunk) return null
    if (chunk.toBlockExclusive <= to || chunk.fromBlock > from + 1) return null
    const me = ctx.accountAddress.toLowerCase()
    let expected = 0n
    const txHashes: string[] = []
    for (const event of events) {
      if (event.blockNumber <= from || event.blockNumber > to) continue
      const sender = event.from.toLowerCase()
      const recipient = event.to.toLowerCase()
      if (sender === recipient) continue
      if (recipient === me) expected += BigInt(event.amount)
      else if (sender === me) expected -= BigInt(event.amount)
      else continue
      if (!txHashes.includes(event.txHash)) txHashes.push(event.txHash)
    }
    for (const record of withdrawals.list()) {
      if (record.phase === "failed") continue
      if (record.networkId && record.networkId !== ctx.networkId) continue
      // A settled burn without its block predates the field; it is not in this window.
      if (record.blockNumber === undefined) {
        if (WITHDRAWAL_TERMINAL_PHASES.has(record.phase)) continue
        return null
      }
      if (record.blockNumber <= from || record.blockNumber > to) continue
      if (record.rawAmount === undefined) return null
      expected -= BigInt(record.rawAmount)
    }
    return { expected, txHashes }
  }

  private scheduleRefresh(): void {
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = setTimeout(() => {
      this.debounce = null
      this.tickNow().catch((err) => logger.warn(`${LOG_PREFIX} refresh failed:`, err))
    }, REFRESH_DEBOUNCE_MS)
  }
}

function terminalKeys(txs: Transaction[]): Set<string> {
  const out = new Set<string>()
  for (const tx of txs) {
    if (tx.status === "pending") continue
    if ("action" in tx && tx.action === TokenActionEnum.RECEIVE) continue
    out.add(tx.txHash || tx.queueId || String(tx.timestamp))
  }
  return out
}

function advancedKeys(records: readonly WithdrawalRecord[]): Set<string> {
  const out = new Set<string>()
  for (const r of records) if (r.phase !== "submitting") out.add(r.l2TxHash || r.localId)
  return out
}
