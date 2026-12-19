/**
 * The chain-native source of the account's L2 transfer history, one pass at a time.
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
 * history. Only a pass's first chunk advances PXE; the rest read at its anchor, since each new
 * anchor wipes the token's note discovery. The cursor never persists past the source's
 * `anchorBlock` (PXE's synced block): head is the node tip, but `listIncoming` only sees what PXE
 * has decrypted, and PXE lags head until a fresh read advances it. Advancing the cursor to head
 * would skip every block in the gap. The anchor is sampled BEFORE each list: it
 * is monotone, so a pre-read never exceeds the list's true coverage, while a post-read could claim
 * blocks a mid-pass sync added that the list never saw. While the anchor trails head a pass stops at
 * the anchor, and a snapshot source's later pass advances it once the anchor step lets it (below). A
 * source without `readSnapshot` relies on its caller to advance PXE before each pass. An anchor
 * below the cursor means PXE was rebuilt (store wipe, generation change) — the cursor rewinds to it
 * so the re-decrypted blocks are rescanned, just like a head that regressed below the cursor. An
 * event whose row cannot be read yet (a registry outage, a missing block time) holds the chunk's
 * cursor, so the pass reads short and the Task reads the range again. Each pass rescans
 * `REORG_MARGIN` blocks behind the cursor (the store's txHash dedup makes that free).
 *
 * Every await that leaves the device is bounded by a timeout and ends when the pass is aborted, so
 * no hung RPC or registry fetch can wedge a pass or outlive it. A catch-up read gets a longer
 * bound: a fresh device's first note discovery can outlast the normal one, and a timed-out or
 * abandoned read keeps running in PXE's queue ahead of its retry.
 * A pass given `idleAt` skips the scan while head is still there: `headBlock` is a plain node read
 * but the pass's first read advances PXE. Until head is `ANCHOR_STEP_BLOCKS` past the anchor the
 * last scan read, a pass that is not `full` skips the scan too: each advance clears the PXE's
 * per-contract sync cache, so the scan advances only in steps, unless the last read is
 * `ANCHOR_STEP_MS` old. That age is a clock no new block signals, so `readDueAt` names when the read
 * falls due, for the Task that runs the passes. A `full` pass (a wake: resume, pull-to-refresh)
 * never skips.
 * A pass given `holdAnchor` reads at the current anchor, which the boot holds until it settles. The
 * wallet's first read of a session waits for its first advance, so that anchor is never one an
 * earlier session left. The anchor step holds back no pass after a held one.
 *
 * Snapshot sources return events and balances from one validated PXE anchor. With a `balance`
 * target, each chunk writes its snapshot's balances before event attribution and persistence, so
 * their failures cannot withhold a balance. The `transferScan` Task runs the account's passes, and
 * `previousAccountScan` a rotated wallet's previous account's.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { TokenInTxService } from "../../types/tokens"
import type { PaylinkTransaction, TokenTransaction, Transaction } from "../../types/transactions"
import type { OnNetwork } from "../../types/networkStamp"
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
} from "../../xmtp/receiverTypes"
import { syncCatchUp, type CatchUp } from "../store/catchUp"
import { bestEffort, WalletError } from "../errors"
import type { Database, Write } from "../store/database"
import type { Operations } from "../operations/operations"
import type { BalanceStore } from "../balances/balances"
import type { Milestones } from "../runtime/milestones"
import { within } from "../runtime/runtime"
import { holdsTransfer, transferRowId } from "./transfers"
import { logger } from "../../utils/logger"
import { LEGACY_TRANSFER_SCAN_CURSOR } from "../../storageMigrations/scanCursors"
import { PaylinkActionEnum, TokenActionEnum } from "@obsidion/core/constants"
import { ANCHOR_STEP_BLOCKS, ANCHOR_STEP_MS } from "@obsidion/sdk"

export type { ScannedTransferEvent, TransferEventSource }

const LOG_PREFIX = "[transferEvents]"
export const TRANSFER_SCAN_POLL_INTERVAL_MS = 5_000
export const TRANSFER_SCAN_REORG_MARGIN = 64
export const TRANSFER_SCAN_MAX_BLOCKS_PER_TICK = 10_000
/** Cursor lag that hides a pass behind the activity skeleton: a rebuild or a gap of many hours, not a reopen. */
export const TRANSFER_SCAN_CATCH_UP_BLOCKS = 1_000
export const TRANSFER_SCAN_SOURCE_TIMEOUT_MS = 30_000
export const TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS = 300_000
const CURSOR_PREFIX = "acct/transferScanCursor/"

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

/** Where the account's own scan writes the balances each snapshot read. */
export interface BalanceTarget {
  store: Pick<BalanceStore, "write">
  scope: string
  /** Main's token: the balance every snapshot must carry, and the one boot waits for. */
  tokenAddress: string
}

export interface TransferEventsDeps {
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
  tags: ITagForwardResolver
  contacts: ContactsByL2
  token: { address: string; symbol: string; decimals: number }
  /** The account's own scan: each chunk's snapshot balances, written before its events. */
  balance?: BalanceTarget
  /** Passed at the first balance written and at each pass that reads up to head. */
  milestones?: Pick<Milestones, "mark">
  sourceTimeoutMs?: number
  catchUpTimeoutMs?: number
  /** Where a pass that rebuilds history holds the activity skeleton. */
  catchUp?: CatchUp
}

export interface TransferScanPass {
  /** Ends the pass at once, letting go of its holds; not a failure. */
  signal?: AbortSignal
  /** The head the last full pass reached: while head is still there, the pass reads no events. */
  idleAt?: number
  /** A wake: the anchor step never skips it. */
  full?: boolean
  /** Reads at the current anchor, which the boot holds until settled, unless the last pass failed. */
  holdAnchor?: boolean
}

export interface TransferScanResult {
  /** False when a chunk could not complete: its cursor holds for the next pass. */
  complete: boolean
  /** Set when only events whose rows cannot be read yet held the cursor: every read landed. */
  deferred?: true
  /** What stopped the pass when a read or write threw. */
  error?: unknown
  /** The head the pass read every chunk up to; absent when it skipped, stopped or PXE trailed. */
  atHead?: number
  /** The rows the pass filed. */
  filed: readonly Transaction[]
}

export interface TransferEvents {
  pass(ctx: TransferScanContext, opts?: TransferScanPass): Promise<TransferScanResult>
}

/** The account's own scan, which also writes its balances. */
export interface AccountScanner extends TransferEvents {
  /** Reads the balances alone at a fresh anchor and writes them; whether Main's was stored. */
  readBalance(): Promise<boolean>
  /**
   * When the read the anchor step holds back falls due, by the page's `now`: the last pass saw head
   * past the anchor the last scan read. Undefined once a scan reads up to the head it saw.
   */
  readDueAt(): number | undefined
}

export function accountScanner(
  deps: TransferEventsDeps & { source: WalletSyncSource; balance: BalanceTarget },
): AccountScanner {
  const events = transferEvents(deps)
  let passesRunning = 0
  return {
    ...events,
    /** One pass, then a warm-up of the payment's contracts at the anchor it leaves. */
    async pass(ctx, opts = {}) {
      passesRunning++
      try {
        return await events.pass(ctx, opts)
      } finally {
        // Once per anchor in the wallet, so an idle pass's call costs one header read.
        if (--passesRunning === 0 && !opts.signal?.aborted) deps.source.warm?.()
      }
    },
    async readBalance() {
      const { anchorBlock, ...read } = await deps.source.readBalanceSnapshot()
      const stored = await writeBalances(deps.balance, read, anchorBlock)
      // A running pass warms when it ends; a warm-up now would queue ahead of its reads.
      if (passesRunning === 0) deps.source.warm?.()
      return stored
    },
  }
}

/** Writes each token a read holds; whether Main's was stored, not passed over for a newer read. */
async function writeBalances(
  { store, scope, tokenAddress }: BalanceTarget,
  { balances, readAt }: Partial<WalletBalanceRead>,
  anchor: number,
): Promise<boolean> {
  if (balances?.[tokenAddress] === undefined)
    throw new WalletError("balance.unread", "wallet snapshot omitted its balance")
  let stored = false
  for (const [token, value] of Object.entries(balances)) {
    const main = token === tokenAddress
    const wrote = await store.write(
      scope,
      token,
      value,
      anchor,
      readAt?.[token],
      // Named, Main's cached read shows on the next boot before the token builds.
      main ? WALLET_TOKEN_SYMBOL : undefined,
    )
    if (main) stored = wrote
  }
  return stored
}

export function transferEvents(
  deps: TransferEventsDeps,
): TransferEvents & Pick<AccountScanner, "readDueAt"> {
  const sourceTimeoutMs = deps.sourceTimeoutMs ?? TRANSFER_SCAN_SOURCE_TIMEOUT_MS
  const catchUpTimeoutMs = deps.catchUpTimeoutMs ?? TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS
  /** The anchor the last scan read up to; undefined lets the next pass read. */
  let lastScannedAnchor: number | undefined
  /** When the last scan read, by the page's `now`. */
  let lastReadAt = 0
  /** The head the last pass saw. */
  let lastHead: number | undefined
  /** The last pass failed: the next one reads at head even under a hold. */
  let failed = false

  /**
   * One pass. Incomplete when a chunk could not complete: its cursor holds for the next pass. A
   * pass that throws still returns the rows its earlier chunks filed.
   */
  async function pass(
    ctx: TransferScanContext,
    opts: TransferScanPass = {},
  ): Promise<TransferScanResult> {
    const { signal } = opts
    const filed: Transaction[] = []
    // ponytail: one pass, complete or not, ends the catch-up; a partial history then lands live.
    let endCatchUp: (() => void) | undefined
    const release = () => {
      endCatchUp?.()
      endCatchUp = undefined
    }
    signal?.addEventListener("abort", release)
    try {
      const read = await scan(ctx, opts, filed, () => {
        if (!signal?.aborted) endCatchUp ??= (deps.catchUp ?? syncCatchUp).begin()
      })
      // A pass that reads short leaves the anchor step nothing to hold: its retry reads again.
      if (read === "deferred" || read === false) lastScannedAnchor = undefined
      if (read === "deferred") return { complete: false, deferred: true, filed }
      if (read === false) failed = true
      return { complete: read !== false, atHead: read || undefined, filed }
    } catch (error) {
      if (signal?.aborted) return { complete: true, filed }
      lastScannedAnchor = undefined
      failed = true
      return { complete: false, error, filed }
    } finally {
      signal?.removeEventListener("abort", release)
      release()
    }
  }

  /**
   * The head when every chunk up to it completed (cursor at head), `deferred` when only events
   * that cannot be read yet held a chunk, false when its balance did not write, and undefined
   * when the pass ended early. `catchUp` holds the activity skeleton for
   * the pass: no cursor, or one more than `TRANSFER_SCAN_CATCH_UP_BLOCKS` behind head.
   */
  async function scan(
    ctx: TransferScanContext,
    { signal, idleAt, full, holdAnchor }: TransferScanPass,
    filed: Transaction[],
    catchUp: () => void,
  ): Promise<number | "deferred" | false | undefined> {
    /** Records the anchor a scan read. A held one records none, so the pass after the hold advances. */
    function scanned(at: number): void {
      lastScannedAnchor = holdAnchor ? undefined : at
      lastReadAt = deps.now()
    }
    const head = await bounded(deps.source.headBlock(), "headBlock", signal)
    lastHead = head
    let cursor = await loadCursor(ctx)

    // A head behind the cursor means the chain was rebuilt shorter than the margin reaches. Pull
    // the cursor back to the surviving head, else the blocks between them are never rescanned and
    // a transfer re-included on the new chain is lost for good.
    if (cursor !== undefined && head < cursor) {
      logger.warn(`${LOG_PREFIX} head ${head} regressed below cursor ${cursor}; rewinding`)
      await saveCursor(ctx, head)
      cursor = head
    }

    let anchor = await readAnchor(head, signal)
    // PXE rebuilt below the cursor: rewind so its re-decrypted blocks are rescanned.
    if (cursor !== undefined && anchor < cursor) {
      logger.warn(`${LOG_PREFIX} anchor ${anchor} below cursor ${cursor}; rewinding`)
      await saveCursor(ctx, anchor)
      cursor = anchor
    }

    let from = Math.max(1, Math.min(cursor ?? 1, head) - TRANSFER_SCAN_REORG_MARGIN)
    if (head < from) return undefined
    // Head static since the last full pass: nothing new to decrypt, so skip the PXE sync.
    if (head === idleAt) return undefined
    // Each advance clears the PXE's per-contract sync cache, so a pass advances only once head is
    // `ANCHOR_STEP_BLOCKS` past the anchor the last scan read, or once that read is `ANCHOR_STEP_MS`
    // old. Until then the anchor stays, so a read finds nothing new.
    const behind = lastScannedAnchor === undefined ? 0 : head - lastScannedAnchor
    const stepHeld =
      behind > 0 && behind < ANCHOR_STEP_BLOCKS && deps.now() - lastReadAt < ANCHOR_STEP_MS
    if (!full && stepHeld) return undefined

    // Catching up: rows from this pass land behind the activity skeleton, released when the pass ends.
    let readTimeoutMs = sourceTimeoutMs
    if (cursor === undefined || head - cursor > TRANSFER_SCAN_CATCH_UP_BLOCKS) {
      catchUp()
      readTimeoutMs = catchUpTimeoutMs
    }
    let synced = false
    while (from <= head) {
      // A pass stopped mid-way ends without counting as a failure.
      if (signal?.aborted) return undefined
      const chunkEnd = Math.min(from + TRANSFER_SCAN_MAX_BLOCKS_PER_TICK - 1, head)
      const fresh = !synced && (!holdAnchor || failed)
      const snapshot = deps.source.readSnapshot
        ? await bounded(
            deps.source.readSnapshot(from, chunkEnd + 1, { fresh }),
            "readSnapshot",
            signal,
            readTimeoutMs,
          )
        : {
            // Sampled before the list, so it never claims blocks the list did not see.
            anchorBlock: await readAnchor(head, signal),
            events: await bounded(
              deps.source.listIncoming(from, chunkEnd + 1),
              "listIncoming",
              signal,
              readTimeoutMs,
            ),
            balances: undefined,
          }
      if (deps.source.readSnapshot) failed = false
      synced = true
      if (signal?.aborted) return undefined
      anchor = snapshot.anchorBlock
      // Write the balance before attribution or persistence can defer an event. The bounded
      // snapshot has no side effects: a late result after timeout/stop can never write here.
      const balanceComplete = await writeSnapshotBalances(anchor, snapshot, signal)
      const ingested = await ingestEvents(ctx, snapshot.events, signal)
      if (signal?.aborted) return undefined
      const scannedTo = Math.min(chunkEnd, anchor)
      const covered = ingested.complete && balanceComplete && scannedTo >= from
      filed.push(...(await save(ctx, ingested.writes, covered ? scannedTo : undefined)))
      if (!balanceComplete) return false
      if (!ingested.complete) return "deferred"
      if (anchor < chunkEnd) {
        scanned(anchor) // the scan resumes once a pass advances the anchor
        return undefined
      }
      from = chunkEnd + 1
    }
    scanned(anchor)
    deps.milestones?.mark("historyAtHead")
    return head
  }

  function readDueAt(): number | undefined {
    const last = lastScannedAnchor
    if (last === undefined || lastHead === undefined || lastHead <= last) return undefined
    return lastReadAt + ANCHOR_STEP_MS
  }

  /** Writes the snapshot's balances and passes `firstBalance`; a failure fails the pass. */
  async function writeSnapshotBalances(
    anchor: number,
    read: Partial<WalletBalanceRead>,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    const { balance, milestones } = deps
    if (!balance || signal?.aborted) return true
    const write = async () => {
      await writeBalances(balance, read, anchor)
      milestones?.mark("firstBalance")
      return true
    }
    const ok = await bestEffort("balance.unread", bounded(write(), "writeBalances", signal))
    return ok === true || signal?.aborted === true
  }

  function readAnchor(head: number, signal: AbortSignal | undefined): Promise<number> {
    if (!deps.source.anchorBlock) return Promise.resolve(head)
    return bounded(deps.source.anchorBlock(), "anchorBlock", signal)
  }

  /**
   * Saves a chunk's rows, with the cursor once they are all in, as one transaction: a cursor saved
   * without its rows would skip them for good.
   */
  async function save(
    ctx: TransferScanContext,
    writes: readonly Filing[],
    cursor: number | undefined,
  ): Promise<Transaction[]> {
    if (writes.length === 0 && cursor === undefined) return []
    return deps.db.write(async (w) => {
      const rows: Transaction[] = []
      for (const write of writes) {
        const row = await write(w)
        if (row) rows.push(row)
      }
      if (cursor !== undefined) w.put(cursorKey(ctx), String(cursor))
      return rows
    })
  }

  /**
   * Each of the account's events' place among its transaction's transfers. The source lists a
   * transaction's transfers in order, and all of them in one chunk. An older build filed whichever
   * transfer it read first under the bare hash, so the transfer that row records takes the first
   * place. A transaction whose rows do not read gets no places.
   */
  async function placesOf(
    ctx: TransferScanContext,
    events: readonly ScannedTransferEvent[],
  ): Promise<Map<ScannedTransferEvent, number>> {
    const byTx = new Map<string, ScannedTransferEvent[]>()
    for (const event of events) {
      if (!direction(event, ctx)) continue
      const hash = event.txHash.toLowerCase()
      byTx.set(hash, [...(byTx.get(hash) ?? []), event])
    }
    const places = new Map<ScannedTransferEvent, number>()
    for (const [hash, transfers] of byTx) {
      const rows =
        transfers.length > 1
          ? await bestEffort("scan.incomplete", deps.transactionStore.allByHash(hash))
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
  async function ingestEvents(
    ctx: TransferScanContext,
    events: ScannedTransferEvent[],
    signal: AbortSignal | undefined,
  ): Promise<{ complete: boolean; writes: Filing[] }> {
    let complete = true
    const writes: Filing[] = []
    const places = await placesOf(ctx, events)
    for (const event of events) {
      if (signal?.aborted) return { complete: false, writes: [] }
      const action = direction(event, ctx)
      if (!action) continue
      const place = places.get(event)
      // Its transaction's rows did not read: hold the cursor and place it next pass.
      if (place === undefined) {
        complete = false
        continue
      }
      const ingested = await bestEffort(
        "scan.incomplete",
        ingest(event, place, ctx, action, signal)
          .then((write) => ({ write }))
          .catch((error: unknown) => {
            throw new WalletError("scan.incomplete", event.txHash, { cause: error })
          }),
      )
      if (!ingested) {
        if (signal?.aborted) return { complete: false, writes: [] }
        // Hold the cursor: the next pass reads the event again.
        complete = false
        continue
      }
      if (ingested.write) writes.push(ingested.write)
    }
    return { complete, writes }
  }

  function bounded<T>(
    promise: Promise<T>,
    label: string,
    signal: AbortSignal | undefined,
    ms: number = sourceTimeoutMs,
  ): Promise<T> {
    return within(promise, label, { ms, signal })
  }

  /**
   * The operation holding this hash. Operations that have not loaded could hold it, so the chunk
   * waits for them.
   */
  function operationOf(txHash: string): string | undefined {
    const view = deps.operations?.view.get()
    if (!view) return undefined
    if (!view.loaded || view.failed)
      throw new WalletError("scan.incomplete", "operations not loaded")
    const hash = txHash.toLowerCase()
    return view.records.find((r) => r.txHash?.toLowerCase() === hash)?.operationId
  }

  /** Self-transfers, moves with `ownAccount` and other accounts' events are neither. */
  function direction(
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
  async function ingest(
    event: ScannedTransferEvent,
    place: number,
    ctx: TransferScanContext,
    action: "send" | "receive",
    signal: AbortSignal | undefined,
  ): Promise<Filing | undefined> {
    const store = deps.transactionStore
    const op = operationOf(event.txHash)
    if (op) {
      const { operations } = deps
      const { memo } = event
      return async (w) => {
        await operations?.apply(op, { type: "settled", at: deps.now() }, w)
        if (memo) await operations?.apply(op, { type: "noted", memo }, w)
        return undefined
      }
    }
    // A verified payout lane: the escrow paid this account's claim. No sender to attribute, and no
    // hash check: the write upgrades a plain receive filed before the lane was read and is a no-op
    // on any other row, so a claim row is never duplicated.
    if (action === "receive" && event.paylinkPayout) {
      const { flavor } = event.paylinkPayout
      const timestamp = await timestampOf(event, signal)
      if (signal?.aborted) return undefined
      const row = payoutRow({
        action: PaylinkActionEnum.CLAIM,
        txHash: event.txHash,
        flavor,
        token: buildTokenInTxService(deps.token),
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
        ? await bounded(attributeSender(event, ctx), "attributeCounterparty", signal)
        : event.to
    if (action === "send") {
      await bounded(adoptRecipient(event, ctx), "adoptRecipient", signal)
    }
    const timestamp = await timestampOf(event, signal)
    // The awaits above can outlive a stop; never write once the pass is stopped.
    if (signal?.aborted) return undefined
    const row = scannedRow({
      action,
      txHash: event.txHash,
      from: action === "receive" ? counterparty : ctx.accountTag,
      senderL2Address: event.from,
      to: action === "receive" ? ctx.accountTag : counterparty,
      recipientL2Address: event.to,
      token: buildTokenInTxService(deps.token),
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
  async function timestampOf(
    event: ScannedTransferEvent,
    signal: AbortSignal | undefined,
  ): Promise<number> {
    const timestamp = await bounded(
      deps.source.blockTimestampMs(event.blockNumber),
      "blockTimestampMs",
      signal,
    )
    if (timestamp === undefined)
      throw new WalletError("scan.incomplete", `block ${event.blockNumber} time unavailable`)
    return timestamp
  }

  /**
   * Display attribution: a saved contact's tag wins, when the Registry vouched for it; else the
   * claimed tag, only when the registry resolves it to the on-chain sender; else the raw address.
   * Whoever pays the user is most likely someone they know, so the sender becomes a contact, and a
   * row the wallet added for them is approved.
   * A resolver transport failure throws so the caller defers.
   */
  async function attributeSender(
    event: ScannedTransferEvent,
    ctx: TransferScanContext,
  ): Promise<string> {
    const contact = await bestEffort("unknown", deps.contacts.findByL2Address(event.from))
    if (contact?.tag) {
      if (contact.autoAdded) await approve(event.from)
      return contact.tag
    }
    if (!event.senderTag) return event.from
    const adopted = await adoptTag(event.senderTag, event.from, ctx)
    return adopted ? event.senderTag : event.from
  }

  /**
   * The sender's mirror of `attributeSender`: the recipient tag it wrote into its own event copy
   * becomes an approved contact once the registry resolves it to the on-chain `to`. An existing
   * `autoAdded` row for `to` is approved without a registry read. The row keeps the raw address
   * either way; contact history resolves the display name from it.
   */
  async function adoptRecipient(
    event: ScannedTransferEvent,
    ctx: TransferScanContext,
  ): Promise<void> {
    const contact = await bestEffort("unknown", deps.contacts.findByL2Address(event.to))
    if (contact?.tag) {
      if (contact.autoAdded) await approve(event.to)
      return
    }
    if (!event.recipientTag) return
    await adoptTag(event.recipientTag, event.to, ctx)
  }

  /** Approves the `autoAdded` row at `l2Address`; a failed write is logged and skipped. */
  async function approve(l2Address: string): Promise<void> {
    const approved = deps.contacts.approveL2?.(l2Address)
    if (approved) await bestEffort("contact.unsaved", approved)
  }

  /** Saves `tag` as a contact when the registry resolves it to `l2Address`; throws on transport failure. */
  async function adoptTag(
    tag: string,
    l2Address: string,
    ctx: TransferScanContext,
  ): Promise<boolean> {
    const resolved = await deps.tags.resolveL2(tag, ctx.networkId)
    if (!resolved || resolved.l2Address.toLowerCase() !== l2Address.toLowerCase()) {
      logger.warn(`${LOG_PREFIX} tag "${tag}" does not resolve to ${l2Address}; using address`)
      return false
    }
    const added = deps.contacts.registerL2?.({ tag, l2Address })
    if (added) await bestEffort("contact.unsaved", added)
    return true
  }

  async function loadCursor(ctx: TransferScanContext): Promise<number | undefined> {
    return block(await deps.db.get(cursorKey(ctx)))
  }

  /** A rewind covers no rows, so it saves alone. */
  function saveCursor(ctx: TransferScanContext, block: number): Promise<void> {
    return deps.db.write(async (w) => w.put(cursorKey(ctx), String(block)))
  }

  return { pass, readDueAt }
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

/** Row token for a verified receive. The row keeps the amount, in base units. */
export function buildTokenInTxService(args: {
  address: string
  symbol: string | undefined
  decimals: number
}): TokenInTxService {
  const symbol = args.symbol?.trim() || "?"
  return {
    address: args.address,
    name: symbol,
    symbol,
    decimals: args.decimals,
    logo: "",
  }
}
