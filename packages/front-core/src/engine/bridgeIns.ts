import {
  BRIDGE_IN_TERMINAL,
  type BridgeInRecord,
  type BridgeInStatus,
} from "../core/services/crossChain/types"
import type { SIPADepositRecord } from "../core/services/deposits/SIPADepositStore"
import type { Database, Write } from "./database"
import { WalletError } from "./errors"
import { encodeRecord, loadRecords, persistentStore } from "./persistentStore"
import type { Loaded } from "./recordSource"
import { derived, memoryStore, type ReadonlyStore } from "./store"

/** The blob earlier builds kept bridge-ins in, one JSON object keyed by lowercase origin hash. */
export const KEY_BRIDGE_INS = "@obsidion/crossChain/bridgeIns"

const PREFIX = "acct/bridgeIns"

const key = (hash: string) => hash.toLowerCase()

export const isBridgeInPending = (record: Pick<BridgeInRecord, "status">) =>
  !BRIDGE_IN_TERMINAL.includes(record.status)

/** Whether `record` was sent as `hash`, its own or one a sped-up resend replaced. */
export const bridgeInSentAs = (
  record: Pick<BridgeInRecord, "originTxHash" | "replacedHashes">,
  hash: string | undefined,
) =>
  hash !== undefined &&
  [record.originTxHash, ...(record.replacedHashes ?? [])].some((h) => key(h) === key(hash))

/**
 * The account's bridge-ins, one record each, keyed by lowercase origin hash. The bridge view
 * creates a record once its call is sent; the tracker changes it after.
 */
export interface BridgeIns {
  /** Saved records, newest first; `hydrated` once they loaded. */
  readonly list: ReadonlyStore<Loaded<BridgeInRecord>>
  readonly ready: Promise<void>
  /** When the provider last answered for each record, by lowercase origin hash; not saved. */
  readonly checkedAt: ReadonlyStore<ReadonlyMap<string, number>>
  /** Every record, read once. */
  all(): Promise<readonly BridgeInRecord[]>
  get(originTxHash: string): Promise<BridgeInRecord | undefined>
  create(record: BridgeInRecord): Promise<BridgeInRecord>
  /**
   * Saves what a read learned about a pending record: its nonce, or a resend's hash, which moves
   * the record to that key in one write.
   */
  revise(originTxHash: string, read: BridgeInRecord): Promise<void>
  /** Applies the provider's report to a pending record; the record when it changed. */
  report(
    originTxHash: string,
    status: BridgeInStatus,
    at: number,
  ): Promise<BridgeInRecord | undefined>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** The records a `KEY_BRIDGE_INS` blob holds. A malformed blob holds none. */
export function decodeBridgeIns(raw: string | null | undefined): BridgeInRecord[] {
  let parsed: unknown
  try {
    parsed = raw === null || raw === undefined ? undefined : JSON.parse(raw)
  } catch {
    return []
  }
  if (!isRecord(parsed)) return []
  return Object.values(parsed).filter(
    (value): value is BridgeInRecord =>
      isRecord(value) && typeof value.originTxHash === "string" && typeof value.status === "string",
  ) as BridgeInRecord[]
}

/** Whether a bridge-in is bridging to, or has paid, its recipient. */
export const bridgeInDelivers = (record: Pick<BridgeInRecord, "status">) =>
  record.status === "pending" || record.status === "filled"

/** The bridge-in bridging to, or that paid, `address`, a deposit address. */
export const bridgeInPaying = (records: readonly BridgeInRecord[], address: string) =>
  records.find((r) => bridgeInDelivers(r) && key(r.recipient) === key(address))

/** A deposit replayed onto this device, which another device may have bridged in. */
export const mayBeBridgedIn = (record: Pick<SIPADepositRecord, "replayed" | "intent" | "direct">) =>
  record.replayed === true && !record.intent && !record.direct

/** `status` over `record`, stamped `endTime` once it ends; undefined when nothing changes. */
export function bridgeInReported(
  record: BridgeInRecord,
  status: BridgeInStatus,
  at: number,
): BridgeInRecord | undefined {
  if (!isBridgeInPending(record) || status.status === record.status) return undefined
  return { ...record, ...status, ...(isBridgeInPending(status) ? {} : { endTime: at }) }
}

export function createBridgeIns({ db }: { db: Database }): BridgeIns {
  const migrate = async (from: number | undefined, w: Write): Promise<void> => {
    if (from !== undefined) throw new WalletError("invariant", `bridgeIns: unknown version ${from}`)
    // The blob stays for a rollback.
    for (const record of decodeBridgeIns(await w.get(KEY_BRIDGE_INS)))
      w.put(`${PREFIX}/${key(record.originTxHash)}`, encodeRecord(record))
  }
  const store = persistentStore<BridgeInRecord>(db, {
    prefix: PREFIX,
    version: 1,
    id: (record) => key(record.originTxHash),
    migrate,
    load: "all",
  })
  const list = derived([store.view], ({ records, loaded, failed }) => ({
    records: [...records].sort((a, b) => b.startTime - a.startTime),
    hydrated: loaded && !failed,
  }))
  const checkedAt = memoryStore<ReadonlyMap<string, number>>(new Map())
  return {
    list,
    ready: store.ready,
    checkedAt: checkedAt.readonly,
    all: () => loadRecords(store.view),
    get: (originTxHash) => store.get(key(originTxHash)),
    async create(record) {
      await store.put(record)
      return record
    },
    async revise(originTxHash, read) {
      const from = key(originTxHash)
      const to = key(read.originTxHash)
      await store.ready
      await db.write(async (w) => {
        const current = await store.get(from, w)
        if (!current || !isBridgeInPending(current)) return
        const next: BridgeInRecord = {
          ...current,
          originTxHash: read.originTxHash,
          replacedHashes: read.replacedHashes,
          nonce: read.nonce,
          nonceHint: read.nonceHint,
        }
        if (from !== to) await store.remove(from, w)
        await store.put(next, w)
      })
      const checked = checkedAt.get().get(from)
      if (from === to || checked === undefined) return
      const moved = new Map(checkedAt.get())
      moved.delete(from)
      checkedAt.set(moved.set(to, checked))
    },
    async report(originTxHash, status, at) {
      const id = key(originTxHash)
      const next = await store.apply(
        id,
        (current) => current && bridgeInReported(current, status, at),
      )
      checkedAt.set(new Map(checkedAt.get()).set(id, at))
      return next
    },
  }
}
