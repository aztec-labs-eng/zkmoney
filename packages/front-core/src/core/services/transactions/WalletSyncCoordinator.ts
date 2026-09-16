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
 * With `flagDroppedNotes` it also reconciles each synced chunk: the balance change between the
 * previous anchor and this one must be at least what the chunk's Transfer events and the account's
 * burns imply. PXE drops a note whose signer the token has not approved without any prod-level
 * trace, and the Transfer event still arrives, so a short balance is the only signal. A shortfall
 * emits `syncIntegrity` for the chunk and flags `noteDropped` only the transfers it can be pinned
 * on: the window's single transfer, or the one set of receives whose amounts add up to it exactly.
 * A send among several transfers leaves the window unattributed, since the change a send lost has
 * no event to size it. The rule is fail-safe: a missed drop is acceptable, a false alarm is not,
 * so the check is skipped whenever the window cannot be accounted for exactly: first chunk after
 * start, PXE rebuild, chunk short of the anchor, a source without the anchor hash or the burns, or
 * a baseline block the chain no longer holds (a reorg that replaced it and was caught up before
 * this pass would otherwise compare balances of two chains).
 *
 * Balance movements with no Transfer event, and how the check treats them:
 *   - `withdraw` burn (also swap-on-withdraw): debit of the gross amount. Read from the account's
 *     own `Withdraw` events at the same anchor, so a burn made from another device counts too;
 *     the local withdrawal records only trigger refreshes.
 *   - Deposit consumption: `balance_of` counts stored unspent deposits, so `store_deposit` is a
 *     credit at store time and spending one later nets to the Transfer it funds. Credits pass.
 *   - Paylink escrow funding: the escrow pulls a token `transfer` from the creator; a send event.
 *   - Paylink claim and refund: the escrow `transfer`s to the claimant or back to the creator; a
 *     receive event on the receiving side, nothing on the other.
 *   - Paylink `claim_to_l1`: the escrow burns its own balance; the user's balance is untouched.
 *   - Fees: every payment method (ObsidionFPC, ClaimFPC, PasswordFPC, SponsorFPC) settles in fee
 *     juice; no path debits the oxide token for a fee.
 */

import {
  type ScannedTransferEvent,
  type ScannedWithdrawEvent,
  type WalletSyncSource,
  TokenActionEnum,
} from "@obsidion/sdk"
import type { Transaction } from "../../../types/transactions"
import type { WithdrawalRecord } from "../bridge/types"
import { globalEventEmitter } from "../GlobalEventEmitter"
import {
  TransferEventScanner,
  type ScannedChunkRange,
  type SyncedChunk,
  type TransferEventScannerOptions,
  type TransferScanContext,
} from "./TransferEventScanner"
import { logger } from "src/utils/logger"

const LOG_PREFIX = "[WalletSyncCoordinator]"
/** Collapses race terminalisations (original + replacement leg) into one refresh. */
const REFRESH_DEBOUNCE_MS = 500
/** Longest a `refresh()` issued before any coordinator started will wait for one. */
const REFRESH_WAIT_MS = 60_000
/** Transfers within one subset enumeration; beyond it a shortfall goes unattributed. */
const MAX_ATTRIBUTED_TRANSFERS = 16

/** One transfer of a reconciled window and the account's net movement from it. */
interface WindowTransfer {
  txHash: string
  credit: bigint
}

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
  /**
   * Reconcile each chunk and flag `noteDropped` transfers (see above). The front enabling it
   * renders the flag and registers `SyncIntegrityNotificationProducer`.
   */
  flagDroppedNotes?: boolean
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

  /** Scanners stopped while still working; a store reset waits for them too. */
  private static draining = new Set<Promise<void>>()
  /** Coordinators between `start()` and their scanner start; a store reset stops them too. */
  private static starting = new Set<WalletSyncCoordinator>()
  /** While set, `start()` refuses: a store reset is under way and nothing may touch PXE. */
  private static quiesced = false

  /**
   * Stop the running coordinator, wait for every scanner still working (also ones a visibility
   * change stopped earlier without waiting) and refuse new starts until {@link resume}, so
   * nothing touches PXE while the caller wipes its store.
   */
  static async quiesce(): Promise<void> {
    WalletSyncCoordinator.quiesced = true
    WalletSyncCoordinator.active?.stop()
    for (const pending of [...WalletSyncCoordinator.starting]) pending.stop()
    while (WalletSyncCoordinator.draining.size > 0) {
      await Promise.all(WalletSyncCoordinator.draining)
    }
  }

  /** Lift {@link quiesce}; the next `start()` runs again. */
  static resume(): void {
    WalletSyncCoordinator.quiesced = false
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
  private baseline: { anchor: number; hash: string; balance: bigint } | null = null
  private context: TransferScanContext | null = null

  constructor(options: WalletSyncCoordinatorOptions) {
    const { balance, transactions, withdrawals, ...scannerOptions } = options
    this.opts = options
    this.scanner = new TransferEventScanner({
      ...scannerOptions,
      onSynced: async (synced) => {
        const value = synced.balance
        if (value === undefined) throw new Error("Wallet snapshot omitted its balance")
        await balance.store.updateBalance(
          balance.scope,
          balance.tokenAddress,
          value,
          synced.anchorBlock,
        )
        await this.reconcile({ ...synced, balance: value })
      },
    })
  }

  async start(context: TransferScanContext): Promise<void> {
    this.stop()
    if (WalletSyncCoordinator.quiesced) {
      logger.warn(`${LOG_PREFIX} start refused: sync quiesced for a store reset`)
      return
    }
    this.context = context
    const generation = this.generation
    // A reset that begins while the baseline read below is pending stops this coordinator through
    // `starting`; the generation check then abandons the start.
    WalletSyncCoordinator.starting.add(this)
    try {
      if (this.opts.transactions) {
        const onTransactionsUpdated = () => void this.checkTransactions()
        globalEventEmitter.onTransactionsUpdated(onTransactionsUpdated)
        this.unsubscribe.push(() =>
          globalEventEmitter.offTransactionsUpdated(onTransactionsUpdated),
        )
        await this.checkTransactions() // baseline; never refreshes
        if (generation !== this.generation || WalletSyncCoordinator.quiesced) return
      }
      if (this.opts.withdrawals) {
        this.seenAdvanced = advancedKeys(this.opts.withdrawals.list())
        this.unsubscribe.push(
          this.opts.withdrawals.onListChanged((records) =>
            this.diff("seenAdvanced", advancedKeys(records)),
          ),
        )
      }
    } finally {
      WalletSyncCoordinator.starting.delete(this)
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
    if (this.scanner.busy) {
      const drained: Promise<void> = this.scanner
        .drain()
        .finally(() => WalletSyncCoordinator.draining.delete(drained))
      WalletSyncCoordinator.draining.add(drained)
    }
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
  private async reconcile(synced: SyncedChunk & { balance: bigint }): Promise<void> {
    if (!this.opts.flagDroppedNotes) return
    const { anchorBlock: anchor, anchorBlockHash: hash, balance, withdrawals } = synced
    // Without the anchor identity and the chain's own burns the window cannot be accounted for.
    if (hash === undefined || withdrawals === undefined || !this.opts.source.blockHash) return
    const previous = this.baseline
    const next = { anchor, hash, balance }
    if (!previous) {
      this.baseline = next
      return
    }
    if (anchor === previous.anchor && hash === previous.hash) return // same snapshot
    if (anchor <= previous.anchor) {
      // A rebuilt PXE, or a reorg that replaced the baseline block at the same height.
      this.baseline = next
      return
    }
    if ((await this.opts.source.blockHash(previous.anchor)) !== previous.hash) {
      // The baseline block left the chain; its balance belongs to another history.
      this.baseline = next
      return
    }
    const window = this.accountWindow(
      previous.anchor,
      anchor,
      synced.events,
      withdrawals,
      synced.chunk,
    )
    if (!window) {
      this.baseline = next
      return
    }
    const actual = balance - previous.balance
    if (actual >= window.expected) {
      this.baseline = next
      return
    }
    // The logger is on in web builds: no amounts, no hashes.
    if (window.transfers.length === 0) {
      logger.warn(`${LOG_PREFIX} balance moved without transfer events`, { anchor })
      this.baseline = next
      return
    }
    const dropped = attributeShortfall(window.expected - actual, window.transfers)
    if (dropped.length > 0) await this.opts.transactionStore.markNoteDropped?.(dropped)
    this.baseline = next
    logger.warn(`${LOG_PREFIX} notes dropped in synced chunk`, {
      anchor,
      transfers: window.transfers.length,
      flagged: dropped.length,
    })
    globalEventEmitter.emitSyncIntegrity({ anchor, txHashes: dropped })
  }

  /**
   * The exact movement the window `(from, to]` should have produced, or null when the chunk stops
   * short of the anchor and so cannot hold every event of the window.
   */
  private accountWindow(
    from: number,
    to: number,
    events: ScannedTransferEvent[],
    withdrawals: ScannedWithdrawEvent[],
    chunk: ScannedChunkRange,
  ): { expected: bigint; transfers: WindowTransfer[] } | null {
    const ctx = this.context
    if (!ctx) return null
    if (chunk.toBlockExclusive <= to || chunk.fromBlock > from + 1) return null
    const inWindow = (blockNumber: number) => blockNumber > from && blockNumber <= to
    const me = ctx.accountAddress.toLowerCase()
    const credits = new Map<string, bigint>()
    for (const event of events) {
      if (!inWindow(event.blockNumber)) continue
      const sender = event.from.toLowerCase()
      const recipient = event.to.toLowerCase()
      if (sender === recipient) continue
      let credit: bigint
      if (recipient === me) credit = BigInt(event.amount)
      else if (sender === me) credit = -BigInt(event.amount)
      else continue
      credits.set(event.txHash, (credits.get(event.txHash) ?? 0n) + credit)
    }
    let expected = 0n
    for (const credit of credits.values()) expected += credit
    for (const burn of withdrawals) {
      if (inWindow(burn.blockNumber)) expected -= burn.amount
    }
    return { expected, transfers: Array.from(credits, ([txHash, credit]) => ({ txHash, credit })) }
  }

  private scheduleRefresh(): void {
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = setTimeout(() => {
      this.debounce = null
      this.tickNow().catch((err) => logger.warn(`${LOG_PREFIX} refresh failed:`, err))
    }, REFRESH_DEBOUNCE_MS)
  }
}

/**
 * The transfers a shortfall can be pinned on with certainty: the window's only transfer (a send
 * whatever the size, since its lost change has no event; a receive when it covers the shortfall),
 * or the one set of receives whose credits add up to `missing` exactly. Anything else, a send among
 * several transfers included, stays unattributed.
 */
function attributeShortfall(missing: bigint, transfers: WindowTransfer[]): string[] {
  if (transfers.length === 1) {
    const only = transfers[0]!
    return only.credit < 0n || missing <= only.credit ? [only.txHash] : []
  }
  const receivesOnly = transfers.every((t) => t.credit > 0n)
  if (transfers.length > MAX_ATTRIBUTED_TRANSFERS || !receivesOnly) return []
  let match: string[] | null = null
  for (let mask = 1; mask < 1 << transfers.length; mask++) {
    let sum = 0n
    for (let i = 0; i < transfers.length; i++) if (mask & (1 << i)) sum += transfers[i]!.credit
    if (sum !== missing) continue
    if (match) return []
    match = transfers.filter((_, i) => mask & (1 << i)).map((t) => t.txHash)
  }
  return match ?? []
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
