import {
  WITHDRAWAL_RECORD_VERSION,
  WITHDRAWAL_TERMINAL_PHASES,
  type WithdrawalRecord,
} from "../../core/services/bridge/types"
import type { OnNetwork } from "../../types/networkStamp"
import type { Database, Write } from "../store/database"
import { decodeRecord, loadRecords, persistentStore } from "../store/persistentStore"
import type { Loaded } from "../store/recordSource"
import { derived, type ReadonlyStore } from "../store/store"
import {
  decodeWithdrawals,
  KEY_WITHDRAWALS,
  migrateWithdrawals,
} from "../../storageMigrations/withdrawals"
import {
  withdrawalTransition,
  type BurnExecutor,
  type WithdrawalEvent,
} from "./withdrawalTransition"

export const WITHDRAWAL_SUBMIT_TIMEOUT_MS = 10 * 60 * 1000

export function newWithdrawalLocalId(at: number): string {
  return `wdraw_${at.toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

export interface WithdrawalsDeps {
  db: Database
  now: () => number
}

export interface Withdrawals {
  readonly list: ReadonlyStore<Loaded<WithdrawalRecord>>
  readonly settled: ReadonlyStore<boolean>
  readonly ready: Promise<void>
  all(): Promise<readonly WithdrawalRecord[]>
  get(keyOrHash: string, w?: Write): Promise<WithdrawalRecord | undefined>
  byHash(l2TxHash: string, w?: Write): Promise<WithdrawalRecord | undefined>
  create(record: OnNetwork<WithdrawalRecord>, w?: Write): Promise<WithdrawalRecord>
  adopt(
    record: OnNetwork<WithdrawalRecord>,
  ): Promise<{ record: WithdrawalRecord; adopted: boolean }>
  apply(keyOrHash: string, event: WithdrawalEvent, w?: Write): Promise<WithdrawalRecord | undefined>
  remove(keyOrHash: string, w?: Write): Promise<void>
  failInterrupted(now: number, maxAgeMs: number): Promise<WithdrawalRecord[]>
  migrateExecutors(
    burnOf: (record: WithdrawalRecord) => BurnExecutor | undefined,
  ): Promise<WithdrawalRecord[]>
}

const PREFIX = "acct/withdrawals"

const key = (id: string) => id.toLowerCase()

export function storedWithdrawals(db: {
  get(key: string): string | null | undefined
  keys(prefix: string): string[]
}): WithdrawalRecord[] {
  const out = new Map<string, WithdrawalRecord>()
  for (const k of db.keys(`${PREFIX}/`)) {
    const raw = db.get(k)
    if (raw === null || raw === undefined) continue
    const record = decodeRecord(raw) as WithdrawalRecord
    if (typeof record?.localId === "string") out.set(key(record.localId), record)
  }
  for (const [id, record] of decodeWithdrawals(db.get(KEY_WITHDRAWALS), key)) {
    if (!out.has(id)) out.set(id, record)
  }
  return [...out.values()]
}

export function createWithdrawals(deps: WithdrawalsDeps): Withdrawals {
  const { db } = deps
  const store = persistentStore<WithdrawalRecord, "hash">(db, {
    prefix: PREFIX,
    version: 1,
    id: (record) => key(record.localId),
    migrate: (from, w) => migrateWithdrawals(from, w, { prefix: PREFIX, key }),
    indexes: { hash: (record) => (record.l2TxHash ? [key(record.l2TxHash)] : []) },
    load: "all",
  })
  const list = derived([store.view], ({ records, loaded, failed }) => ({
    records: [...records].sort((a, b) => b.startTime - a.startTime),
    hydrated: loaded && !failed,
  }))
  const all = () => loadRecords(store.view)
  const writing = async <T>(w: Write | undefined, fn: (w: Write) => Promise<T>): Promise<T> => {
    if (w) return fn(w)
    await store.ready
    return db.write(fn)
  }
  const byHash = async (l2TxHash: string, w?: Write) => {
    if (!l2TxHash) return undefined
    const hash = key(l2TxHash)
    const [indexed] = await loadRecords(store.where("hash", hash))
    const record = indexed && (await store.get(key(indexed.localId), w))
    return record?.l2TxHash && key(record.l2TxHash) === hash ? record : undefined
  }
  const get = async (keyOrHash: string, w?: Write) =>
    (await store.get(key(keyOrHash), w)) ?? byHash(keyOrHash, w)
  const applyAll = (events: readonly (readonly [string, WithdrawalEvent])[], w?: Write) =>
    writing(w, async (w) => {
      const changed: WithdrawalRecord[] = []
      const now = deps.now()
      for (const [id, event] of events) {
        const record = await get(id, w)
        const next = record && withdrawalTransition(record, event, now)
        if (!next) continue
        await store.put(next, w)
        changed.push(next)
      }
      return changed
    })

  const create = async (record: OnNetwork<WithdrawalRecord>, w?: Write) => {
    const stamped: WithdrawalRecord = {
      ...record,
      version: record.version ?? WITHDRAWAL_RECORD_VERSION,
      networkId: record.networkId.toLowerCase(),
    }
    const stored =
      WITHDRAWAL_TERMINAL_PHASES.has(stamped.phase) && !stamped.endTime
        ? { ...stamped, endTime: deps.now() }
        : stamped
    await store.put(stored, w)
    return stored
  }

  return {
    list,
    settled: derived([store.view], ({ loaded, failed }) => loaded || failed),
    ready: store.ready,
    all,
    get,
    byHash,
    create,
    adopt: (record) =>
      writing(undefined, async (w) => {
        const held =
          (await store.get(key(record.localId), w)) ??
          (record.l2TxHash ? await byHash(record.l2TxHash, w) : undefined)
        if (held) return { record: held, adopted: false }
        return { record: await create(record, w), adopted: true }
      }),
    async apply(keyOrHash, event, w) {
      const [next] = await applyAll([[keyOrHash, event]], w)
      return next
    },
    remove: (keyOrHash, w) =>
      writing(w, async (w) => {
        const record = await get(keyOrHash, w)
        await store.remove(key(record?.localId ?? keyOrHash), w)
      }),
    async failInterrupted(now, maxAgeMs) {
      const due = (await all()).filter((r) => now - r.startTime >= maxAgeMs)
      return applyAll(due.map((r) => [r.localId, { type: "interrupted" }] as const))
    },
    async migrateExecutors(burnOf) {
      const due = (await all()).filter((r) => (r.version ?? 1) < WITHDRAWAL_RECORD_VERSION)
      return applyAll(
        due.map((r) => {
          const burn = r.deployment && !r.deployment.executor ? burnOf(r) : undefined
          return [r.localId, { type: "executorMigrated", burn }] as const
        }),
      )
    },
  }
}
