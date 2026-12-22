import { QueueStatus, TokenActionEnum } from "@obsidion/core/constants"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { PaylinkTransaction, TokenTransaction, Transaction } from "../../types/transactions"
import type { OnNetwork } from "../../types/networkStamp"
import { normalizeTag } from "../../utils/normalizeTag"
import type { Database, Write } from "../store/database"
import {
  decodeRecord,
  loadRecords,
  persistentStore,
  timeKey,
  type IndexRange,
  type RecordSet,
} from "../store/persistentStore"
import { keepOwned, transferTransition, type TransferEvent } from "./transferTransition"
import {
  ACTIVITY,
  legacyRow,
  legacyRows,
  migrateTransfers,
} from "../../storageMigrations/transfers"
import { legacyLinkRows, moveLinksOut } from "../paylinks/paylinks"
import type { PaylinkRecord } from "../paylinks/paylinkTransition"
import { operationIndex, operationRows } from "../operations/operations"
import type { OperationRecord } from "../operations/operationTransition"
import { subscribedStore } from "../store/liveStore"
import type { ReadonlyStore } from "../store/store"

export const RECENT_ROWS = 10

export type TransferIndex =
  | "time"
  | "hash"
  | "request"
  | "peer"
  | "pending"
  | "unfinalized"
  | "reorged"

export const PENDING = "1"
export const REORGED = "1"

export type Recorded<T extends Transaction> =
  | { tx: T; inserted: true }
  | { tx: Transaction; inserted: false }

export interface TransfersDeps {
  db: Database
  now: () => number
}

export interface Transfers {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<Transaction>>
  where(index: TransferIndex, at: string | IndexRange): ReadonlyStore<RecordSet<Transaction>>
  get(id: string, w?: Write): Promise<Transaction | undefined>
  byHash(txHash: string, w?: Write): Promise<Transaction | undefined>
  allByHash(txHash: string, w?: Write): Promise<Transaction[]>
  hasTxHash(txHash: string, w?: Write): Promise<boolean>
  apply(id: string, event: TransferEvent, w?: Write): Promise<Transaction | undefined>
  record<T extends Transaction>(
    row: OnNetwork<T>,
    opts?: { replaces?: TokenActionEnum.RECEIVE; event?: number },
    w?: Write,
  ): Promise<Recorded<T>>
  backfillMemo(txHash: string, memo: string, w?: Write): Promise<boolean>
  untag(tag: string, address: string, w?: Write): Promise<number>
  demoteByTxHash(
    txHash: string,
    opts?: { terminal?: "failed" },
  ): Promise<{ matched: boolean; reorgEpoch?: number }>
  anchorByHash(
    txHash: string,
    at: { tier: Transaction["tier"]; blockNumber?: number; blockHash?: string },
  ): Promise<void>
  settleByHash(
    txHash: string,
    status: QueueStatus.SUCCESS | QueueStatus.FAILED,
    completionTime: number,
    reorgEpoch?: number,
  ): Promise<{ matched: boolean }>
  all(): Promise<readonly Transaction[]>
  importHistoricRows(rows: readonly object[]): Promise<number>
}

const lower = (value: string) => value.toLowerCase()

export const transferRowId = (txHash: string, event = 0): string =>
  event ? `${lower(txHash)}:${event}` : lower(txHash)

function isTransferRow(row: Transaction): boolean {
  if (row.action !== TokenActionEnum.SEND && row.action !== TokenActionEnum.RECEIVE) return false
  const hash = lower(row.txHash)
  return row.id === hash || row.id.startsWith(`${hash}:`)
}

export const holdsTransfer =
  (id: string) =>
  (row: Transaction): boolean =>
    row.id === id || !isTransferRow(row)

export const rowKey = (row: Transaction): string =>
  isTransferRow(row) && row.id !== lower(row.txHash) ? row.id : row.txHash || row.id

const PREFIX = "acct/transfers"
const LINKS = "acct/paylinks"
const OPERATIONS = "acct/operations"

function values(...raw: (string | undefined | null | false)[]): string[] {
  return [...new Set(raw.flatMap((v) => (v && !v.includes("/") ? [lower(v)] : [])))]
}

const peerOf = (raw: string | undefined) =>
  !raw ? undefined : /^0x/i.test(raw) ? raw : normalizeTag(raw) ?? undefined

const INDEXES: Record<TransferIndex, (row: Transaction) => readonly string[]> = {
  time: (row) => [timeKey(row.timestamp)],
  hash: (row) => values(row.txHash),
  request: (row) => values((row as TokenTransaction).requestId),
  peer: (row) => {
    const tx = row as TokenTransaction
    if (tx.action === "send") return values(peerOf(tx.to), peerOf(tx.toTag))
    if (tx.action === "receive") return values(peerOf(tx.from), peerOf(tx.senderL2Address))
    return []
  },
  pending: (row) => (row.status === "pending" ? [PENDING] : []),
  unfinalized: (row) =>
    row.detailedStatus !== QueueStatus.CANCELLED &&
    row.tier !== TxStatus.FINALIZED &&
    row.tier !== TxStatus.DROPPED &&
    row.txHash &&
    row.networkId
      ? values(`${row.networkId}:${timeKey(row.timestamp)}`)
      : [],
  reorged: (row) => ((row.reorgEpoch ?? 0) > 0 ? [REORGED] : []),
}

export const unfinalizedBefore = (
  networkId: string,
  beforeMs: number,
  limit: number,
  after?: Transaction,
): IndexRange => {
  const net = lower(networkId)
  return {
    after: after ? `${net}:${timeKey(after.timestamp)}/${after.id}` : `${net}:`,
    before: `${net}:${timeKey(beforeMs)}`,
    limit,
  }
}

export function storedTransfers(db: {
  get(key: string): string | null | undefined
  keys(prefix: string): string[]
}): object[] {
  const read = <R>(prefix: string) =>
    db.keys(`${prefix}/`).flatMap((k) => {
      const raw = db.get(k)
      return raw === null || raw === undefined ? [] : [decodeRecord(raw) as R]
    })
  const ops = read<OperationRecord>(OPERATIONS)
  const saved = legacyLinkRows(
    [...read<Transaction>(PREFIX), ...read<Transaction>(ACTIVITY)],
    read<PaylinkRecord>(LINKS),
    operationIndex(ops),
  )
  const own = operationRows({ records: ops, loaded: true, failed: false }).records
  return [...saved, ...own, ...legacyRows((k) => db.get(k))]
}

export function createTransfers(deps: TransfersDeps): Transfers {
  const { db } = deps
  const store = persistentStore<Transaction, TransferIndex>(db, {
    prefix: PREFIX,
    version: 8,
    id: (row) => row.id,
    migrate: (from, w) => migrateTransfers(from, w, { db, prefix: PREFIX, now: deps.now }),
    indexes: INDEXES,
    load: { index: "time", window: RECENT_ROWS, reverse: true },
  })
  const writing = async <T>(w: Write | undefined, fn: (w: Write) => Promise<T>): Promise<T> => {
    if (w) return fn(w)
    await store.ready
    return db.write(fn)
  }
  const carrying = async (txHash: string, w?: Write): Promise<Transaction[]> => {
    if (!txHash) return []
    const hash = lower(txHash)
    const [indexed, keyed] = await Promise.all([
      loadRecords(store.where("hash", hash)),
      store.get(hash, w),
    ])
    const ids = [...new Set([...(keyed ? [keyed.id] : []), ...indexed.map((row) => row.id)])]
    const current = await Promise.all(ids.map((id) => store.get(id, w)))
    return current.flatMap((row) => (row && lower(row.txHash) === hash ? [row] : []))
  }
  const byHash = (txHash: string, w?: Write) => carrying(txHash, w).then((rows) => rows[0])
  const apply = (id: string, event: TransferEvent, w?: Write) =>
    store.apply(id, (row) => row && transferTransition(row, event), w)

  return {
    ready: store.ready,
    view: store.view,
    where: store.where,
    get: store.get,
    byHash,
    allByHash: carrying,
    hasTxHash: async (txHash, w) => (await carrying(txHash, w)).length > 0,
    apply,
    record: <T extends Transaction>(
      row: OnNetwork<T>,
      opts: { replaces?: TokenActionEnum.RECEIVE; event?: number } = {},
      w?: Write,
    ): Promise<Recorded<T>> =>
      writing(w, async (w): Promise<Recorded<T>> => {
        const id = transferRowId(row.txHash, opts.event)
        const existing = (await carrying(row.txHash, w)).find(holdsTransfer(id))
        if (existing && existing.action !== opts.replaces) return { tx: existing, inserted: false }
        const txHash = lower(row.txHash)
        const tx: T = {
          ...row,
          id: existing?.id ?? id,
          txHash,
          networkId: row.networkId.toLowerCase(),
        }
        await store.put(tx, w)
        return { tx, inserted: true }
      }),
    backfillMemo: (txHash, memo, w) =>
      writing(w, async (w) => {
        const row = await byHash(txHash, w)
        if (!row || (row as { memo?: string }).memo) return false
        return !!(await store.apply(
          row.id,
          (current) => current && keepOwned(current, { ...current, memo } as Transaction),
          w,
        ))
      }),
    untag: (tag, address, w) =>
      writing(w, async (w) => {
        const peer = peerOf(tag)
        if (!peer) return 0
        let changed = 0
        for (const row of await loadRecords(store.where("peer", peer))) {
          if (!untagged(row, tag, address)) continue
          const next = await store.apply(
            row.id,
            (current) => {
              const plain = current && untagged(current, tag, address)
              return plain && keepOwned(current, plain)
            },
            w,
          )
          if (next) changed++
        }
        return changed
      }),
    demoteByTxHash: (txHash, opts = {}) =>
      writing(undefined, async (w) => {
        const [first, ...rest] = await carrying(txHash, w)
        if (!first) return { matched: false }
        const event = { type: "demoted", at: deps.now(), terminal: opts.terminal } as const
        const next = await apply(first.id, event, w)
        for (const row of rest) await apply(row.id, event, w)
        return { matched: true, reorgEpoch: (next ?? first).reorgEpoch }
      }),
    anchorByHash: (txHash, at) =>
      writing(undefined, async (w) => {
        const event = { type: "anchored", ...at } as const
        for (const row of await carrying(txHash, w)) await apply(row.id, event, w)
      }),
    settleByHash: (txHash, status, completionTime, reorgEpoch) =>
      writing(undefined, async (w) => {
        const rows = await carrying(txHash, w)
        if (rows.length === 0) return { matched: false }
        const event = { type: "confirmed", at: completionTime, status, epoch: reorgEpoch } as const
        for (const row of rows) await apply(row.id, event, w)
        return { matched: true }
      }),
    all: () => loadRecords(store.where("time", {})),
    importHistoricRows: (legacy) =>
      writing(undefined, async (w) => {
        const saved = await loadRecords(store.where("time", {}))
        const hashes = new Set<string>()
        const whole = new Set<string>()
        const ids = new Set<string>()
        const links = new Set(
          (await db.range(`${LINKS}/`)).flatMap(([, raw]) => {
            const { paylink } = decodeRecord(raw) as PaylinkRecord
            return paylink ? [paylink] : []
          }),
        )
        const index = (row: Transaction) => {
          ids.add(row.id)
          if (row.txHash) hashes.add(lower(row.txHash))
          if (row.txHash && !isTransferRow(row)) whole.add(lower(row.txHash))
          const link = (row as PaylinkTransaction).paylink
          if (isLink(row) && link) links.add(link)
        }
        saved.forEach(index)
        const put: string[] = []
        let added = 0
        for (const [i, raw] of legacy.entries()) {
          const kept: Record<string, unknown> = { ...raw }
          delete kept.queueId
          const converted = historicRow(legacyRow(kept, i))
          const { id } = raw as { id?: unknown }
          const row =
            typeof id === "string" && isTransferRow({ ...converted, id })
              ? { ...converted, id }
              : converted
          const transfer = isTransferRow(row)
          const hash = row.txHash ? lower(row.txHash) : undefined
          const link = isLink(row) ? (row as PaylinkTransaction).paylink : undefined
          if (!hash && !link) continue
          const carried = hash ? await carrying(hash, w) : []
          const held = transfer ? carried.find(holdsTransfer(row.id)) : carried[0]
          if (held) {
            const next = withCounterpartyTag(held, row)
            if (next)
              await store.apply(held.id, (current) => current && keepOwned(current, next), w)
            continue
          }
          const covered = hash && (transfer ? whole : hashes).has(hash)
          if (covered || (link && links.has(link)) || ids.has(row.id)) continue
          index(row)
          await store.put(row, w)
          put.push(row.id)
          added++
        }
        await moveLinksOut(w, put)
        return added
      }),
  }
}

function withCounterpartyTag(held: Transaction, row: Transaction): Transaction | undefined {
  if (held.action !== row.action) return undefined
  const into = held as TokenTransaction
  const from = row as TokenTransaction
  if (row.action === TokenActionEnum.SEND && from.toTag && !into.toTag) {
    return { ...held, toTag: from.toTag } as Transaction
  }
  if (
    row.action === TokenActionEnum.RECEIVE &&
    from.from &&
    from.senderL2Address &&
    from.from !== from.senderL2Address &&
    into.from?.toLowerCase() === from.senderL2Address.toLowerCase()
  ) {
    return { ...held, from: from.from } as Transaction
  }
  return undefined
}

export function untagged(row: Transaction, tag: string, address: string): Transaction | undefined {
  const tx = row as TokenTransaction
  const peer = peerOf(tag)
  const at = (raw: string | undefined) => !!raw && lower(raw) === lower(address)
  if (tx.action === TokenActionEnum.RECEIVE && peerOf(tx.from) === peer && at(tx.senderL2Address))
    return { ...row, from: tx.senderL2Address } as Transaction
  if (tx.action === TokenActionEnum.SEND && peerOf(tx.toTag) === peer && at(tx.to)) {
    const plain = { ...tx }
    delete plain.toTag
    return plain as Transaction
  }
  return undefined
}

const isLink = (row: Transaction) =>
  typeof (row as PaylinkTransaction).emailPaymentAction === "string"

function historicRow(row: Transaction): Transaction {
  if (row.status !== "pending") return row
  return {
    ...row,
    status: "failed",
    detailedStatus: QueueStatus.FAILED,
    progress: 100,
    endTime: row.endTime ?? row.timestamp,
    failure: { code: "tx.failed" },
  }
}

export const TRANSFER_PAGE = 50

export interface TransferPages {
  readonly rows: ReadonlyStore<RecordSet<Transaction> & { complete: boolean }>
  more(): void
}

export function transferPages(
  transfers: Pick<Transfers, "where">,
  page = TRANSFER_PAGE,
): TransferPages {
  type Shown = RecordSet<Transaction> & { complete: boolean }
  type Page = { limit: number; records: ReadonlyStore<RecordSet<Transaction>> }
  const pageOf = (limit: number): Page => ({
    limit,
    records: transfers.where("time", { reverse: true, limit }),
  })
  let held = [pageOf(page)]
  let offs: (() => void)[] = []
  let watching = false
  const publish = () => {
    const next = held[held.length - 1].records.get()
    if (held.length > 1 && next.loaded) {
      offs.shift()?.()
      held = held.slice(1)
    } else if (held.length > 1 && next.failed) {
      if (offs.length === held.length) offs.pop()?.()
      held = held.slice(0, -1)
    }
    const { limit, records } = held[0]
    const set = records.get()
    shown.set({ ...set, complete: set.loaded && set.records.length < limit })
  }
  const watch = ({ records }: Page) => offs.push(records.subscribe(publish))
  const shown = subscribedStore<Shown>(
    { records: [], loaded: false, failed: false, complete: false },
    () => {
      watching = true
      held.forEach(watch)
      publish()
      return () => {
        watching = false
        offs.forEach((stop) => stop())
        offs = []
      }
    },
  )
  return {
    rows: shown.readonly,
    more() {
      const current = shown.get()
      if (held.length > 1 || !current.loaded || current.complete) return
      const next = pageOf(held[0].limit + page)
      held = [...held, next]
      if (watching) watch(next)
      publish()
    },
  }
}
