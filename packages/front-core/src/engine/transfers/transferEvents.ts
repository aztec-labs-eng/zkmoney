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

export type { ScannedTransferEvent, TransferEventSource }

const LOG_PREFIX = "[transferEvents]"
export const TRANSFER_SCAN_POLL_INTERVAL_MS = 5_000
export const TRANSFER_SCAN_REORG_MARGIN = 64
export const TRANSFER_SCAN_MAX_BLOCKS_PER_TICK = 10_000
export const TRANSFER_SCAN_CATCH_UP_BLOCKS = 1_000
export const TRANSFER_SCAN_SOURCE_TIMEOUT_MS = 30_000
export const TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS = 300_000
const CURSOR_PREFIX = "acct/transferScanCursor/"

function cursorKey(ctx: TransferScanContext): string {
  const scope = ctx.endpointScope ? `/${ctx.endpointScope}` : ""
  return `${CURSOR_PREFIX}${ctx.networkId}${scope}/${ctx.accountAddress.toLowerCase()}`
}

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
  accountTag: string
  networkId: string
  endpointScope?: string
  ownAccount?: string
}

export interface BalanceTarget {
  store: Pick<BalanceStore, "write">
  scope: string
  tokenAddress: string
}

export interface TransferEventsDeps {
  now: () => number
  source: TransferEventSource & Partial<Pick<WalletSyncSource, "readSnapshot">>
  db: Database
  transactionStore: TransactionStoreWrites
  operations?: Pick<Operations, "view" | "apply">
  tags: ITagForwardResolver
  contacts: ContactsByL2
  token: { address: string; symbol: string; decimals: number }
  balance?: BalanceTarget
  milestones?: Pick<Milestones, "mark">
  sourceTimeoutMs?: number
  catchUpTimeoutMs?: number
  catchUp?: CatchUp
}

export interface TransferScanPass {
  signal?: AbortSignal
  idleAt?: number
  holdAnchor?: boolean
}

export interface TransferScanResult {
  complete: boolean
  deferred?: true
  error?: unknown
  atHead?: number
  filed: readonly Transaction[]
}

export interface TransferEvents {
  pass(ctx: TransferScanContext, opts?: TransferScanPass): Promise<TransferScanResult>
}

export interface AccountScanner extends TransferEvents {
  readBalance(): Promise<boolean>
}

export function accountScanner(
  deps: TransferEventsDeps & { source: WalletSyncSource; balance: BalanceTarget },
): AccountScanner {
  return {
    ...transferEvents(deps),
    async readBalance() {
      const { anchorBlock, ...read } = await deps.source.readBalanceSnapshot()
      return writeBalances(deps.balance, read, anchorBlock)
    },
  }
}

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
      main ? WALLET_TOKEN_SYMBOL : undefined,
    )
    if (main) stored = wrote
  }
  return stored
}

export function transferEvents(deps: TransferEventsDeps): TransferEvents {
  const sourceTimeoutMs = deps.sourceTimeoutMs ?? TRANSFER_SCAN_SOURCE_TIMEOUT_MS
  const catchUpTimeoutMs = deps.catchUpTimeoutMs ?? TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS
  let failed = false

  async function pass(
    ctx: TransferScanContext,
    opts: TransferScanPass = {},
  ): Promise<TransferScanResult> {
    const { signal } = opts
    const filed: Transaction[] = []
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
      if (read === "deferred") return { complete: false, deferred: true, filed }
      if (read === false) failed = true
      return { complete: read !== false, atHead: read || undefined, filed }
    } catch (error) {
      if (signal?.aborted) return { complete: true, filed }
      failed = true
      return { complete: false, error, filed }
    } finally {
      signal?.removeEventListener("abort", release)
      release()
    }
  }

  async function scan(
    ctx: TransferScanContext,
    { signal, idleAt, holdAnchor }: TransferScanPass,
    filed: Transaction[],
    catchUp: () => void,
  ): Promise<number | "deferred" | false | undefined> {
    const head = await bounded(deps.source.headBlock(), "headBlock", signal)
    let cursor = await loadCursor(ctx)

    if (cursor !== undefined && head < cursor) {
      logger.warn(`${LOG_PREFIX} head ${head} regressed below cursor ${cursor}; rewinding`)
      await saveCursor(ctx, head)
      cursor = head
    }

    let anchor = await readAnchor(head, signal)
    if (cursor !== undefined && anchor < cursor) {
      logger.warn(`${LOG_PREFIX} anchor ${anchor} below cursor ${cursor}; rewinding`)
      await saveCursor(ctx, anchor)
      cursor = anchor
    }

    let from = Math.max(1, Math.min(cursor ?? 1, head) - TRANSFER_SCAN_REORG_MARGIN)
    if (head < from) return undefined
    if (head === idleAt) return undefined

    let readTimeoutMs = sourceTimeoutMs
    if (cursor === undefined || head - cursor > TRANSFER_SCAN_CATCH_UP_BLOCKS) {
      catchUp()
      readTimeoutMs = catchUpTimeoutMs
    }
    let synced = false
    while (from <= head) {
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
      const balanceComplete = await writeSnapshotBalances(anchor, snapshot, signal)
      const ingested = await ingestEvents(ctx, snapshot.events, signal)
      if (signal?.aborted) return undefined
      const scannedTo = Math.min(chunkEnd, anchor)
      const covered = ingested.complete && balanceComplete && scannedTo >= from
      filed.push(...(await save(ctx, ingested.writes, covered ? scannedTo : undefined)))
      if (!balanceComplete) return false
      if (!ingested.complete) return "deferred"
      if (anchor < chunkEnd) return undefined
      from = chunkEnd + 1
    }
    deps.milestones?.mark("historyAtHead")
    return head
  }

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

  function operationOf(txHash: string): string | undefined {
    const view = deps.operations?.view.get()
    if (!view) return undefined
    if (!view.loaded || view.failed)
      throw new WalletError("scan.incomplete", "operations not loaded")
    const hash = txHash.toLowerCase()
    return view.records.find((r) => r.txHash?.toLowerCase() === hash)?.operationId
  }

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

  async function approve(l2Address: string): Promise<void> {
    const approved = deps.contacts.approveL2?.(l2Address)
    if (approved) await bestEffort("contact.unsaved", approved)
  }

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

  function saveCursor(ctx: TransferScanContext, block: number): Promise<void> {
    return deps.db.write(async (w) => w.put(cursorKey(ctx), String(block)))
  }

  return { pass }
}

type Filing = (w: Write) => Promise<Transaction | undefined>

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

export function payoutRow(input: NewPaylinkPayoutTx): OnNetwork<PaylinkTransaction> {
  return {
    ...input,
    id: input.txHash.toLowerCase(),
    emailPaymentAction: input.action,
    status: "success",
  }
}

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
