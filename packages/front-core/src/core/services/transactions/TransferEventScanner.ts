/**
 * TransferEventScanner — the chain-native source of the account's L2 transfer history.
 *
 * Reads the wallet's own private `Transfer` events from a persisted block cursor and writes a
 * verified row per event: a `receive` when the account is `to`, a `send` when it is `from` (the
 * token delivers every transfer to both parties, so a fresh client rebuilds what it sent too), and
 * a paylink claim row when the source verified the event's payout lane.
 * Nothing arrives off-chain: the sender's tag (and memo / request id) ride the event's `meta`, and
 * the tag is display attribution only — it is kept when the name registry resolves it to the
 * on-chain `from`, else the row shows the raw address and no contact is auto-added. Sends keep the
 * recipient L2 address so contact history can match it and resolve its display name; the recipient
 * tag the sender wrote into its own event copy is adopted as a contact under the same registry
 * check, against the on-chain `to`. Every downstream consumer (the bell, balance refresh, reorg
 * anchoring via `blockNumber`) reads the stored receive; sends only land in the store.
 *
 * Scans run in chunks of at most `MAX_BLOCKS_PER_TICK`; the cursor advances per completed chunk, in
 * one transaction with that chunk's rows, so a failure retries only its own chunk, never the whole
 * history. Only a pass's first chunk syncs PXE; the rest read at its anchor, since each new anchor
 * wipes the token's note discovery. The cursor never persists past the source's `anchorBlock` (PXE's synced block): head is the node tip,
 * but `listIncoming` only sees what PXE has decrypted, and PXE lags whenever a send pins the sync —
 * advancing to head would skip every block in the gap. The anchor is sampled BEFORE each list: it
 * is monotone, so a pre-read never exceeds the list's true coverage, while a post-read could claim
 * blocks a mid-pass sync added that the list never saw. While the anchor trails head a pass stops at
 * the anchor; the wallet moves it once head is `ANCHOR_STEP_BLOCKS` past it, or once it has
 * trailed head for 30 seconds. An anchor
 * below the cursor means PXE was rebuilt (store wipe, generation change) — the cursor rewinds to it
 * so the re-decrypted blocks are rescanned, just like a head that regressed below the cursor. A
 * registry outage holds the chunk's cursor so the range is retried; after `MAX_INGEST_ATTEMPTS`
 * failures the registry lookup — the only shed-able dependency — is dropped and the row is written
 * with the raw sender address, because PXE already validated the event itself: it must be recorded,
 * never skipped. Each pass rescans `REORG_MARGIN` blocks behind the cursor (the store's txHash
 * dedup makes that free).
 *
 * Every await that leaves the device is bounded by a timeout and ends when the pass is aborted, so
 * no hung RPC or registry fetch can wedge a pass or outlive it. A catch-up read gets a longer
 * bound: a fresh device's first note discovery can outlast the normal one, and a timed-out or
 * abandoned read keeps running in PXE's queue ahead of its retry.
 * Until head is `ANCHOR_STEP_BLOCKS` past the anchor the last scan read, a scheduled pass skips the scan —
 * `headBlock` is a plain node read, and the wallet keeps its anchor until then, so a read finds
 * nothing new — unless head is past that anchor and the last read is `ANCHOR_STEP_MS` old, when the
 * wallet moves its anchor. That age is a clock no new block signals, so `readDueAt` names when the
 * read falls due, for whoever runs the passes. A periodic full pass catches a rebuild that did not
 * advance head.
 * A `full` pass (a wake: resume, pull-to-refresh) never skips.
 *
 * Snapshot sources return events and balances from one validated PXE anchor. `onSynced` publishes
 * the snapshot before event attribution/persistence, so their failures cannot withhold a balance.
 * A throwing hook fails the pass and forces a full rescan next pass. The `transferScan` runtime
 * task schedules the account's passes, and `previousAccountScan` a rotated wallet's previous
 * account's.
 */

import type { TokenInTxService } from "../../../types/tokens"
import type { PaylinkTransaction, TokenTransaction, Transaction } from "../../../types/transactions"
import type { OnNetwork } from "../../../types/networkStamp"
import type {
  ScannedTransferEvent,
  TransferEventSource,
  WalletBalanceRead,
  WalletSyncSource,
} from "@obsidion/sdk"
import type {
  ContactsByL2,
  ITagForwardResolver,
  NewIncomingTokenTx,
  NewPaylinkPayoutTx,
  TransactionStoreWrites,
} from "../../../xmtp/receiverTypes"
import { syncCatchUp, type CatchUp } from "../../../engine/store/catchUp"
import { bestEffort, WalletError } from "../../../engine/errors"
import type { Database, Write } from "../../../engine/store/database"
import type { Operations } from "../../../engine/operations/operations"
import { within } from "../../../engine/runtime/runtime"
import { holdsTransfer, transferRowId } from "../../../engine/transfers/transfers"
import { logger } from "../../../utils/logger"
import { LEGACY_TRANSFER_SCAN_CURSOR } from "../../../storageMigrations/scanCursors"
import { PaylinkActionEnum, TokenActionEnum } from "@obsidion/core/constants"
import { ANCHOR_STEP_BLOCKS, ANCHOR_STEP_MS } from "@obsidion/sdk"

export type { ScannedTransferEvent, TransferEventSource }

const LOG_PREFIX = "[TransferEventScanner]"
export const TRANSFER_SCAN_POLL_INTERVAL_MS = 5_000
export const TRANSFER_SCAN_REORG_MARGIN = 64
export const TRANSFER_SCAN_MAX_BLOCKS_PER_TICK = 10_000
/** Cursor lag that hides a pass behind the activity skeleton: a rebuild or a gap of many hours, not a reopen. */
export const TRANSFER_SCAN_CATCH_UP_BLOCKS = 1_000
export const TRANSFER_SCAN_SOURCE_TIMEOUT_MS = 30_000
export const TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS = 300_000
const CURSOR_PREFIX = "acct/transferScanCursor/"
/** Failed ingests for one txHash before attribution degrades to the raw sender address. */
const MAX_INGEST_ATTEMPTS = 3
/** Skipped passes before a full one, so a reorg that rebuilt without advancing head lands. */
const IDLE_TICKS_PER_FULL_PASS = 12

/** A cursor's key: its prefix, then `<network>[/<endpoint scope>]/<account>`. */
function cursorKey(ctx: TransferScanContext): string {
  const scope = ctx.endpointScope ? `/${ctx.endpointScope}` : ""
  return `${CURSOR_PREFIX}${ctx.networkId}${scope}/${ctx.accountAddress.toLowerCase()}`
}

/** The networks a retired database's scan cursors name, in this build's layout and older ones'. */
export function scannedNetworks(db: { keys(prefix: string): string[] }): Set<string> {
  const networks = new Set<string>()
  for (const prefix of [CURSOR_PREFIX, LEGACY_TRANSFER_SCAN_CURSOR]) {
    for (const key of db.keys(prefix)) {
      const network = key.slice(prefix.length).split("/")[0]
      if (network) networks.add(network)
    }
  }
  return networks
}

/** Whether `row` records `event`: the same amount between the same accounts, where it names them. */
function recordsEvent(row: Transaction, event: ScannedTransferEvent): boolean {
  const { amountAtomic, senderL2Address, recipientL2Address } = row as TokenTransaction
  const same = (held: string | undefined, read: string) =>
    !held || held.toLowerCase() === read.toLowerCase()
  return (
    String(amountAtomic) === event.amount &&
    same(senderL2Address, event.from) &&
    same(recipientL2Address, event.to)
  )
}

function block(raw: string | undefined): number | undefined {
  const n = raw === undefined ? NaN : Number(raw)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

export interface TransferScanContext {
  accountAddress: string
  /** Display identity written to the row's `to`. */
  accountTag: string
  networkId: string
  /**
   * Keys the cursor to a non-default node endpoint, so its scans never move the cursor the
   * default endpoint resumes from. Absent on the default endpoint.
   */
  endpointScope?: string
  /**
   * The wallet's other account. A transfer between the two only moves the wallet's own funds, so
   * this scan files none.
   */
  ownAccount?: string
}

export interface TransferEventScannerOptions {
  /** The page's wall time, ms epoch. */
  now: () => number
  source: TransferEventSource & Partial<Pick<WalletSyncSource, "readSnapshot">>
  /** The account's database: the cursor saves in one transaction with the rows it covers. */
  db: Database
  transactionStore: TransactionStoreWrites
  /**
   * This device's operations: a transfer one holds the hash of is its record, so the chain's copy
   * settles it and files no row.
   */
  operations?: Pick<Operations, "view" | "apply">
  /** The rows a chunk filed, once saved. */
  onFiled?: (rows: readonly Transaction[]) => void
  tags: ITagForwardResolver
  contacts: ContactsByL2
  token: { address: string; symbol: string; decimals: number }
  /** Publishes each chunk's validated snapshot before event attribution or persistence. */
  onSynced?: (anchorBlock: number, read?: Partial<WalletBalanceRead>) => Promise<void>
  /** Each pass that read every chunk up to head. */
  onCaughtUp?: () => void
  sourceTimeoutMs?: number
  catchUpTimeoutMs?: number
  /** Where a pass that rebuilds history holds the activity skeleton. */
  catchUp?: CatchUp
}

export interface TransferScanPass {
  /** Skips nothing: a wake, never the cadence. */
  full?: boolean
  /** Ends the pass at once, letting go of its holds; not a failure. */
  signal?: AbortSignal
}

export class TransferEventScanner {
  private readonly opts: TransferEventScannerOptions
  private readonly sourceTimeoutMs: number
  private readonly catchUpTimeoutMs: number
  /** Failed ingest attempts per row id; at `MAX_INGEST_ATTEMPTS` the ingest goes degraded. */
  private readonly ingestAttempts = new Map<string, number>()
  /** The anchor the last scan read up to; undefined forces the next pass to scan. */
  private lastScannedAnchor: number | undefined
  /** When the last scan read, by the page's `now`. */
  private lastReadAt = 0
  /** The head the last pass saw. */
  private lastHead: number | undefined
  private idleTicks = 0

  constructor(options: TransferEventScannerOptions) {
    this.opts = options
    this.sourceTimeoutMs = options.sourceTimeoutMs ?? TRANSFER_SCAN_SOURCE_TIMEOUT_MS
    this.catchUpTimeoutMs = options.catchUpTimeoutMs ?? TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS
  }

  /** One pass. False when a chunk could not complete: its cursor holds for the next pass. */
  async pass(ctx: TransferScanContext, opts: TransferScanPass = {}): Promise<boolean> {
    const { signal } = opts
    if (opts.full) this.idleTicks = IDLE_TICKS_PER_FULL_PASS
    // ponytail: one pass, complete or not, ends the catch-up; a partial history then lands live.
    let endCatchUp: (() => void) | undefined
    const release = () => {
      endCatchUp?.()
      endCatchUp = undefined
    }
    signal?.addEventListener("abort", release)
    try {
      return await this.scan(ctx, opts, () => {
        if (!signal?.aborted) endCatchUp ??= (this.opts.catchUp ?? syncCatchUp).begin()
      })
    } catch (err) {
      if (signal?.aborted) return true
      throw err
    } finally {
      signal?.removeEventListener("abort", release)
      release()
    }
  }

  /**
   * Returns true when every chunk up to head completed (cursor at head). `catchUp` holds the
   * activity skeleton for the pass: no cursor, or one more than `TRANSFER_SCAN_CATCH_UP_BLOCKS`
   * behind head.
   */
  private async scan(
    ctx: TransferScanContext,
    { signal, full }: TransferScanPass,
    catchUp: () => void,
  ): Promise<boolean> {
    const head = await this.bounded(this.opts.source.headBlock(), "headBlock", signal)
    this.lastHead = head
    let cursor = await this.loadCursor(ctx)

    // A head behind the cursor means the chain was rebuilt shorter than the margin reaches. Pull
    // the cursor back to the surviving head, else the blocks between them are never rescanned and
    // a transfer re-included on the new chain is lost for good.
    if (cursor !== undefined && head < cursor) {
      logger.warn(`${LOG_PREFIX} head ${head} regressed below cursor ${cursor}; rewinding`)
      await this.saveCursor(ctx, head)
      cursor = head
    }

    let anchor = await this.readAnchor(head, signal)
    // PXE rebuilt below the cursor: rewind so its re-decrypted blocks are rescanned.
    if (cursor !== undefined && anchor < cursor) {
      logger.warn(`${LOG_PREFIX} anchor ${anchor} below cursor ${cursor}; rewinding`)
      await this.saveCursor(ctx, anchor)
      cursor = anchor
    }

    let from = Math.max(1, Math.min(cursor ?? 1, head) - TRANSFER_SCAN_REORG_MARGIN)
    if (head < from) return true

    // Until head is `ANCHOR_STEP_BLOCKS` past the anchor the last scan read, the wallet mostly keeps
    // that anchor, so a read finds nothing new. It moves an anchor that has trailed head for
    // `ANCHOR_STEP_MS`, so a pass behind head reads again once the last read is that old.
    const last = this.lastScannedAnchor
    const behind = last === undefined ? -1 : head - last
    const anchorUnmoved =
      behind === 0 ||
      (behind > 0 &&
        behind < ANCHOR_STEP_BLOCKS &&
        this.opts.now() - this.lastReadAt < ANCHOR_STEP_MS)
    if (anchorUnmoved && this.idleTicks < IDLE_TICKS_PER_FULL_PASS) {
      this.idleTicks++
      return true
    }
    this.idleTicks = 0

    // Catching up: rows from this pass land behind the activity skeleton, released when the pass ends.
    let readTimeoutMs = this.sourceTimeoutMs
    if (cursor === undefined || head - cursor > TRANSFER_SCAN_CATCH_UP_BLOCKS) {
      catchUp()
      readTimeoutMs = this.catchUpTimeoutMs
    }
    let synced = false
    while (from <= head) {
      // A pass stopped mid-way ends without counting as a failure.
      if (signal?.aborted) return true
      const chunkEnd = Math.min(from + TRANSFER_SCAN_MAX_BLOCKS_PER_TICK - 1, head)
      const snapshot = this.opts.source.readSnapshot
        ? await this.bounded(
            this.opts.source.readSnapshot(
              from,
              chunkEnd + 1,
              // A wake reads at the newest block; other passes let the wallet step its anchor.
              synced ? { assumeSynced: true } : full ? { fresh: true } : undefined,
            ),
            "readSnapshot",
            signal,
            readTimeoutMs,
          )
        : {
            // Sampled before the list, so it never claims blocks the list did not see.
            anchorBlock: await this.readAnchor(head, signal),
            events: await this.bounded(
              this.opts.source.listIncoming(from, chunkEnd + 1),
              "listIncoming",
              signal,
              readTimeoutMs,
            ),
            balances: undefined,
          }
      synced = true
      if (signal?.aborted) return true
      anchor = snapshot.anchorBlock
      // Publish the balance before attribution or persistence can defer an event. The bounded
      // snapshot has no side effects: a late result after timeout/stop can never publish here.
      const balanceComplete = await this.synced(anchor, snapshot, signal)
      const ingested = await this.ingestEvents(ctx, snapshot.events, signal)
      if (signal?.aborted) return true
      const scannedTo = Math.min(chunkEnd, anchor)
      const covered = ingested.complete && balanceComplete && scannedTo >= from
      await this.save(ctx, ingested.writes, covered ? scannedTo : undefined)
      if (!ingested.complete || !balanceComplete) return false
      if (anchor < chunkEnd) {
        this.lastScannedAnchor = anchor // the scan resumes once the wallet moves its anchor
        this.lastReadAt = this.opts.now()
        return true
      }
      from = chunkEnd + 1
    }
    this.lastScannedAnchor = anchor
    this.lastReadAt = this.opts.now()
    this.opts.onCaughtUp?.()
    return true
  }

  /**
   * When the read the anchor step holds back falls due, by the page's `now`: the last pass saw head
   * past the anchor the last scan read. Undefined once a scan reads up to the head it saw.
   */
  readDueAt(): number | undefined {
    const last = this.lastScannedAnchor
    if (last === undefined || this.lastHead === undefined || this.lastHead <= last) return undefined
    return this.lastReadAt + ANCHOR_STEP_MS
  }

  /** Runs the post-sync hook; a failure fails the pass and forces a full pass next time. */
  private async synced(
    anchor: number,
    read: Partial<WalletBalanceRead>,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    if (!this.opts.onSynced || signal?.aborted) return true
    const ok = await bestEffort(
      "balance.unread",
      this.bounded(this.opts.onSynced(anchor, read), "onSynced", signal).then(() => true),
    )
    if (ok || signal?.aborted) return true
    this.lastScannedAnchor = undefined
    return false
  }

  private readAnchor(head: number, signal: AbortSignal | undefined): Promise<number> {
    if (!this.opts.source.anchorBlock) return Promise.resolve(head)
    return this.bounded(this.opts.source.anchorBlock(), "anchorBlock", signal)
  }

  /**
   * Saves a chunk's rows, with the cursor once they are all in, as one transaction: a cursor saved
   * without its rows would skip them for good.
   */
  private async save(
    ctx: TransferScanContext,
    writes: readonly Filing[],
    cursor: number | undefined,
  ): Promise<void> {
    if (writes.length === 0 && cursor === undefined) return
    const filed = await this.opts.db.write(async (w) => {
      const rows: Transaction[] = []
      for (const write of writes) {
        const row = await write(w)
        if (row) rows.push(row)
      }
      if (cursor !== undefined) w.put(cursorKey(ctx), String(cursor))
      return rows
    })
    if (filed.length > 0) this.opts.onFiled?.(filed)
  }

  /**
   * Each of the account's events' place among its transaction's transfers. The source lists a
   * transaction's transfers in order, and all of them in one chunk. An older build filed whichever
   * transfer it read first under the bare hash, so the transfer that row records takes the first
   * place. A transaction whose rows do not read gets no places.
   */
  private async placesOf(
    ctx: TransferScanContext,
    events: readonly ScannedTransferEvent[],
  ): Promise<Map<ScannedTransferEvent, number>> {
    const byTx = new Map<string, ScannedTransferEvent[]>()
    for (const event of events) {
      if (!this.direction(event, ctx)) continue
      const hash = event.txHash.toLowerCase()
      byTx.set(hash, [...(byTx.get(hash) ?? []), event])
    }
    const places = new Map<ScannedTransferEvent, number>()
    for (const [hash, transfers] of byTx) {
      const rows =
        transfers.length > 1
          ? await bestEffort("scan.incomplete", this.opts.transactionStore.allByHash(hash))
          : []
      if (!rows) continue
      const keyed = rows.find((row) => row.id === hash)
      const held = keyed ? transfers.findIndex((event) => recordsEvent(keyed, event)) : -1
      const ordered =
        held > 0 ? [transfers[held]!, ...transfers.filter((_, i) => i !== held)] : transfers
      ordered.forEach((event, place) => places.set(event, place))
    }
    return places
  }

  /** Each event's row write, run by `save`; an event that cannot be read yet holds the cursor. */
  private async ingestEvents(
    ctx: TransferScanContext,
    events: ScannedTransferEvent[],
    signal: AbortSignal | undefined,
  ): Promise<{ complete: boolean; writes: Filing[] }> {
    let complete = true
    const writes: Filing[] = []
    const places = await this.placesOf(ctx, events)
    for (const event of events) {
      if (signal?.aborted) return { complete: false, writes: [] }
      const action = this.direction(event, ctx)
      if (!action) continue
      const place = places.get(event)
      // Its transaction's rows did not read: hold the cursor and place it next pass.
      if (place === undefined) {
        complete = false
        continue
      }
      const id = transferRowId(event.txHash, place)
      const attempts = this.ingestAttempts.get(id) ?? 0
      const degraded = attempts >= MAX_INGEST_ATTEMPTS
      const ingested = await bestEffort(
        "scan.incomplete",
        this.ingest(event, place, ctx, action, degraded, signal)
          .then((write) => ({ write }))
          .catch((error: unknown) => {
            throw new WalletError("scan.incomplete", event.txHash, { cause: error })
          }),
      )
      if (!ingested) {
        if (signal?.aborted) return { complete: false, writes: [] }
        // Hold the cursor and retry; repeated failures shed the registry lookup, never the event.
        this.ingestAttempts.set(id, attempts + 1)
        complete = false
        continue
      }
      if (ingested.write) writes.push(ingested.write)
      this.ingestAttempts.delete(id)
    }
    return { complete, writes }
  }

  private bounded<T>(
    promise: Promise<T>,
    label: string,
    signal: AbortSignal | undefined,
    ms: number = this.sourceTimeoutMs,
  ): Promise<T> {
    return within(promise, label, { ms, signal })
  }

  /**
   * The operation holding this hash. Operations that have not loaded could hold it, so the chunk
   * waits for them.
   */
  private operationOf(txHash: string): string | undefined {
    const view = this.opts.operations?.view.get()
    if (!view) return undefined
    if (!view.loaded || view.failed)
      throw new WalletError("scan.incomplete", "operations not loaded")
    const hash = txHash.toLowerCase()
    return view.records.find((r) => r.txHash?.toLowerCase() === hash)?.operationId
  }

  /** Self-transfers, moves with `ownAccount` and other accounts' events are neither. */
  private direction(
    event: ScannedTransferEvent,
    ctx: TransferScanContext,
  ): "send" | "receive" | undefined {
    const me = ctx.accountAddress.toLowerCase()
    const own = ctx.ownAccount?.toLowerCase()
    const from = event.from.toLowerCase()
    const to = event.to.toLowerCase()
    if (from === to || from === own || to === own) return undefined
    if (to === me) return "receive"
    if (from === me) return "send"
    return undefined
  }

  /**
   * Reads what the event's row needs and returns its write. `place` is the event's place among its
   * transaction's transfers: each files its own row, under `transferRowId`.
   */
  private async ingest(
    event: ScannedTransferEvent,
    place: number,
    ctx: TransferScanContext,
    action: "send" | "receive",
    degraded: boolean,
    signal: AbortSignal | undefined,
  ): Promise<Filing | undefined> {
    const store = this.opts.transactionStore
    const op = this.operationOf(event.txHash)
    if (op) {
      const { operations } = this.opts
      const { memo } = event
      return async (w) => {
        await operations?.apply(op, { type: "settled", at: this.opts.now() }, w)
        if (memo) await operations?.apply(op, { type: "noted", memo }, w)
        return undefined
      }
    }
    // A verified payout lane: the escrow paid this account's claim. No sender to attribute, and no
    // hash check: the write upgrades a plain receive filed before the lane was read and is a no-op
    // on any other row, so a claim row is never duplicated.
    if (action === "receive" && event.paylinkPayout) {
      const { flavor } = event.paylinkPayout
      const timestamp = await this.timestampOf(event, signal)
      if (signal?.aborted) return undefined
      const row = payoutRow({
        action: PaylinkActionEnum.CLAIM,
        txHash: event.txHash,
        flavor,
        token: buildTokenInTxService({ ...this.opts.token, rawAmount: event.amount }),
        amountAtomic: BigInt(event.amount),
        timestamp,
        blockNumber: event.blockNumber,
        memo: event.memo,
        networkId: ctx.networkId,
      })
      return async (w) => {
        const replaces = TokenActionEnum.RECEIVE
        const { tx, inserted } = await store.record(row, { replaces, event: place }, w)
        if (!inserted) return undefined
        logger.log(`${LOG_PREFIX} paylink claim ${event.txHash}`)
        return tx
      }
    }

    // The event's own row, or any row carrying this hash that is not one of its transaction's
    // transfers: the paylink escrow pays the claimant with the same token `transfer`, so a claim or
    // refund arrives here as a `Transfer` to us. Matching only send/receive would file it a second
    // time as a stranger receive. It is also what keeps a send this client made itself from being
    // filed twice. The payout carries the creator's memo, which a claim or refund row written
    // before the tx mined does not have yet.
    const held = await store.allByHash(event.txHash)
    if (held.some(holdsTransfer(transferRowId(event.txHash, place)))) {
      const { memo } = event
      return memo && place === 0
        ? async (w) => {
            await store.backfillMemo(event.txHash, memo, w)
            return undefined
          }
        : undefined
    }

    const counterparty =
      action === "receive"
        ? await this.bounded(
            this.attributeSender(event, ctx, degraded),
            "attributeCounterparty",
            signal,
          )
        : event.to
    if (action === "send") {
      await this.bounded(this.adoptRecipient(event, ctx, degraded), "adoptRecipient", signal)
    }
    const timestamp = await this.timestampOf(event, signal)
    // The awaits above can outlive a stop; never write once the pass is stopped.
    if (signal?.aborted) return undefined
    const row = scannedRow({
      action,
      txHash: event.txHash,
      from: action === "receive" ? counterparty : ctx.accountTag,
      senderL2Address: event.from,
      to: action === "receive" ? ctx.accountTag : counterparty,
      recipientL2Address: event.to,
      token: buildTokenInTxService({ ...this.opts.token, rawAmount: event.amount }),
      timestamp,
      memo: event.memo,
      blockNumber: event.blockNumber,
      requestId: event.requestId,
      amountAtomic: BigInt(event.amount),
      networkId: ctx.networkId,
    })
    return async (w) => {
      const { tx, inserted } = await store.record(row, { event: place }, w)
      if (!inserted) return undefined
      logger.log(`${LOG_PREFIX} ${action} ${event.txHash} ${counterparty}`)
      return tx
    }
  }

  /**
   * PXE decrypted this block, so the node has it; a missing header is transient. The row's date is
   * permanent (the store dedups by hash), so defer and retry rather than stamp the clock.
   */
  private async timestampOf(
    event: ScannedTransferEvent,
    signal: AbortSignal | undefined,
  ): Promise<number> {
    const timestamp = await this.bounded(
      this.opts.source.blockTimestampMs(event.blockNumber),
      "blockTimestampMs",
      signal,
    )
    if (timestamp === undefined)
      throw new WalletError("scan.incomplete", `block ${event.blockNumber} time unavailable`)
    return timestamp
  }

  /**
   * Display attribution: a saved contact's tag wins, when the Registry vouched for it; else the
   * claimed tag, only when the registry resolves it to the on-chain sender (then auto-added as a
   * contact); else the raw address.
   * A resolver transport failure throws so the caller defers — unless `degraded`, which skips the
   * registry entirely and settles for the raw address after repeated deferrals.
   */
  private async attributeSender(
    event: ScannedTransferEvent,
    ctx: TransferScanContext,
    degraded: boolean,
  ): Promise<string> {
    const contact = await bestEffort("unknown", this.opts.contacts.findByL2Address(event.from))
    if (contact?.tag) return contact.tag
    if (!event.senderTag || degraded) return event.from
    const adopted = await this.adoptTag(event.senderTag, event.from, ctx)
    return adopted ? event.senderTag : event.from
  }

  /**
   * The sender's mirror of `attributeSender`: the recipient tag it wrote into its own event copy
   * becomes a contact once the registry resolves it to the on-chain `to`. The row keeps the raw
   * address either way; contact history resolves the display name from it.
   */
  private async adoptRecipient(
    event: ScannedTransferEvent,
    ctx: TransferScanContext,
    degraded: boolean,
  ): Promise<void> {
    if (!event.recipientTag || degraded) return
    const contact = await bestEffort("unknown", this.opts.contacts.findByL2Address(event.to))
    if (contact?.tag) return
    await this.adoptTag(event.recipientTag, event.to, ctx)
  }

  /** Registers `tag` as a contact when the registry resolves it to `l2Address`; throws on transport failure. */
  private async adoptTag(
    tag: string,
    l2Address: string,
    ctx: TransferScanContext,
  ): Promise<boolean> {
    const resolved = await this.opts.tags.resolveL2(tag, ctx.networkId)
    if (!resolved || resolved.l2Address.toLowerCase() !== l2Address.toLowerCase()) {
      logger.warn(`${LOG_PREFIX} tag "${tag}" does not resolve to ${l2Address}; using address`)
      return false
    }
    const added = this.opts.contacts.registerL2?.({ tag, l2Address })
    if (added) await bestEffort("contact.unsaved", added)
    return true
  }

  private async loadCursor(ctx: TransferScanContext): Promise<number | undefined> {
    return block(await this.opts.db.get(cursorKey(ctx)))
  }

  /** A rewind covers no rows, so it saves alone. */
  private saveCursor(ctx: TransferScanContext, block: number): Promise<void> {
    return this.opts.db.write(async (w) => w.put(cursorKey(ctx), String(block)))
  }
}

/** One row's write in a chunk's transaction; the row when it was filed. */
type Filing = (w: Write) => Promise<Transaction | undefined>

/** The row a scanned transfer files. */
export function scannedRow(input: NewIncomingTokenTx): OnNetwork<TokenTransaction> {
  return {
    id: input.txHash.toLowerCase(),
    action: input.action === "send" ? TokenActionEnum.SEND : TokenActionEnum.RECEIVE,
    token: input.token,
    amountAtomic: input.amountAtomic,
    timestamp: input.timestamp,
    status: "success",
    txHash: input.txHash,
    from: input.from,
    to: input.to,
    senderL2Address: input.senderL2Address,
    recipientL2Address: input.recipientL2Address,
    memo: input.memo,
    networkId: input.networkId,
    blockNumber: input.blockNumber,
    requestId: input.requestId,
  }
}

/** The claim or refund row a paylink escrow's payout to this account files. */
export function payoutRow(input: NewPaylinkPayoutTx): OnNetwork<PaylinkTransaction> {
  return {
    ...input,
    id: input.txHash.toLowerCase(),
    emailPaymentAction: input.action,
    status: "success",
  }
}

/** Row token for a verified receive; the display amount follows the send path's `Number` model. */
export function buildTokenInTxService(args: {
  address: string
  symbol: string | undefined
  decimals: number
  rawAmount: string
}): TokenInTxService {
  const symbol = args.symbol?.trim() || "?"
  return {
    address: args.address,
    name: symbol,
    symbol,
    decimals: args.decimals,
    logo: "",
    amount: rawToDisplay(args.rawAmount, args.decimals),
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
  return Number(raw / divisor) + Number(raw % divisor) / Number(divisor)
}
