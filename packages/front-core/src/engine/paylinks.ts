import { DEFAULT_CONTRACTS, PaylinkActionEnum } from "@obsidion/core/constants"
import { keccak256, toBytes } from "viem"
import { ACCOUNT_STORAGE_KEY, TRANSACTIONS_STORAGE_KEY } from "../core/storages/constants"
import type { PaylinkTransaction, Transaction } from "../types/transactions"
import { legacyRow, legacyRows } from "./activityLegacy"
import type { Database, Write } from "./database"
import { WalletError } from "./errors"
import { paylinkTransition, type PaylinkEvent, type PaylinkRecord } from "./paylinkTransition"
import {
  decodeRecord,
  encodeRecord,
  persistentStore,
  timeKey,
  type IndexRange,
  type RecordSet,
} from "./persistentStore"
import type { ReadonlyStore } from "./store"

/** The escrow's recovery key: a hash of its contract type and secret, so no key holds the secret. */
export function linkIdentity(paylinkType: string, secret: string): string {
  return keccak256(toBytes(["paylink-withdrawal-v2", paylinkType, secret].join(":")))
}

const typeOf = (flavor: PaylinkRecord["flavor"]) =>
  flavor === "email" ? DEFAULT_CONTRACTS.paylinkEmail : DEFAULT_CONTRACTS.paylinkDirect

export type PaylinkIndex = "hash" | "open" | "claimed" | "operation"

const PREFIX = "acct/paylinks"
const ACTIVITY = "acct/activity"
const OPEN = "open"

const lower = (value: string | undefined) =>
  value && !value.includes("/") ? [value.toLowerCase()] : []

const INDEXES: Record<PaylinkIndex, (link: PaylinkRecord) => readonly string[]> = {
  hash: (link) => [...new Set([...lower(link.txHash), ...lower(link.refundTxHash)])],
  open: (link) => (!link.isClaimed && !link.isRefunded && !link.isMigrated ? [OPEN] : []),
  claimed: (link) => (link.claimedAt !== undefined ? [timeKey(link.claimedAt)] : []),
  operation: (link) => lower(link.operationId),
}

/** The fields that leave an activity row for the link's record. */
const LINK_FIELDS = [
  "payToEmailSecret",
  "fallbackSecret",
  "obsidionAccountAddress",
  "partialAddress",
  "from",
  "to",
  "memo",
  "fromClaimable",
  "untilClaimable",
  "refundableUntil",
  "paylink",
  "isClaimed",
  "claimedAt",
  "claimedBy",
  "isRefunded",
  "refundTxHash",
  "refundKind",
  "isMigrated",
] as const

const isCreatedLink = (
  row: Transaction,
): row is PaylinkTransaction & { payToEmailSecret: string } =>
  (row as PaylinkTransaction).emailPaymentAction === PaylinkActionEnum.PAY &&
  !!(row as PaylinkTransaction).payToEmailSecret

function recordOf(row: PaylinkTransaction & { payToEmailSecret: string }): PaylinkRecord {
  const link: Record<string, unknown> = {
    id: linkIdentity(typeOf(row.flavor), row.payToEmailSecret),
    timestamp: row.timestamp,
    amountAtomic: row.amountAtomic,
    flavor: row.flavor,
  }
  const carried = [
    "operationId",
    "txHash",
    "networkId",
    "kind",
    "token",
    "tokenAddress",
    "reorgEpoch",
  ]
  for (const field of [...carried, ...LINK_FIELDS]) {
    const value = (row as Record<string, unknown>)[field]
    if (value !== undefined && value !== "") link[field] = value
  }
  return link as PaylinkRecord
}

/** The activity row without its link: the funding transfer, which activity keeps. */
function fundingOf(row: Transaction): Transaction {
  const out: Record<string, unknown> = { ...row }
  for (const field of LINK_FIELDS) delete out[field]
  return out as Transaction
}

/** `kept` with what `other` knows that `kept` does not. */
const merged = (kept: PaylinkRecord, other: PaylinkRecord): PaylinkRecord =>
  ({
    ...other,
    ...Object.fromEntries(Object.entries(kept).filter(([, v]) => v !== undefined)),
  } as PaylinkRecord)

const recordKey = (id: string) => `${PREFIX}/${id}`

/** Stages a record with its index entries, as the store's own put would. */
function stage(w: Write, link: PaylinkRecord): void {
  w.put(recordKey(link.id), encodeRecord(link))
  for (const [index, values] of Object.entries(INDEXES) as [PaylinkIndex, typeof INDEXES.hash][])
    for (const value of values(link)) w.put(`${PREFIX}.i/${index}/${value}/${link.id}`, "")
}

/** Files each link among `rows` under its identity, skipping one already filed. */
async function file(w: Write, rows: readonly Transaction[]): Promise<Set<string>> {
  const links = new Map<string, PaylinkRecord>()
  for (const row of rows) {
    if (!isCreatedLink(row)) continue
    const link = recordOf(row)
    const seen = links.get(link.id)
    links.set(link.id, seen ? merged(seen, link) : link)
  }
  const ids = [...links.keys()]
  const saved = await w.getMany(ids.map(recordKey))
  ids.forEach((id, i) => {
    if (saved[i] === undefined) stage(w, links.get(id)!)
  })
  return new Set(ids)
}

/**
 * Moves every created link out of the account's activity rows into its record, in `w`. A link is
 * filed before its row loses the fields, in the same write, so a secret is never in neither place.
 * Idempotent: a filed link is kept and a stripped row is left. `ids` are the activity rows to read
 * through `w`, which sees what the write staged. The legacy blob is never edited.
 */
export async function moveLinksOut(w: Write, ids: readonly string[]): Promise<void> {
  const raws = await w.getMany(ids.map((id) => `${ACTIVITY}/${id}`))
  const rows = raws.flatMap((raw) => (raw === undefined ? [] : [decodeRecord(raw) as Transaction]))
  await file(w, rows)
  for (const row of rows)
    if (isCreatedLink(row)) w.put(`${ACTIVITY}/${row.id}`, encodeRecord(fundingOf(row)))
}

export interface Paylinks {
  readonly ready: Promise<void>
  /** The links still in escrow. */
  readonly view: ReadonlyStore<RecordSet<PaylinkRecord>>
  query(index: PaylinkIndex, at: string | IndexRange): ReadonlyStore<RecordSet<PaylinkRecord>>
  get(id: string, w?: Write): Promise<PaylinkRecord | undefined>
  /** Files a link made or rebuilt here; one already filed keeps what it holds. */
  put(link: PaylinkRecord, w?: Write): Promise<void>
  /** Applies `event` through `paylinkTransition`; resolves to the new record, or undefined. */
  apply(id: string, event: PaylinkEvent, w?: Write): Promise<PaylinkRecord | undefined>
}

/**
 * The account's created links. Version 1 moves them out of the activity rows, or out of the
 * legacy blob when activity never opened here: the chain cannot give back a link no transfer
 * announced, nor who claimed one. The blob is read as activity reads it, and never edited.
 */
export function createPaylinks({ db }: { db: Database }): Paylinks {
  const store = persistentStore<PaylinkRecord, PaylinkIndex>(db, {
    prefix: PREFIX,
    version: 1,
    id: (link) => link.id,
    indexes: INDEXES,
    load: { index: "open", key: OPEN },
    async migrate(from, w) {
      if (from !== undefined)
        throw new WalletError("invariant", `paylinks: unknown version ${from}`)
      if ((await w.get("acct/meta/activity")) === undefined) {
        const [own, account] = await w.getMany([TRANSACTIONS_STORAGE_KEY, ACCOUNT_STORAGE_KEY])
        const legacy = new Map([
          [TRANSACTIONS_STORAGE_KEY, own],
          [ACCOUNT_STORAGE_KEY, account],
        ])
        await file(w, legacyRows((key) => legacy.get(key)).map(legacyRow))
        return
      }
      const keys = (await db.range(`${ACTIVITY}/`)).map(([key]) => key.slice(ACTIVITY.length + 1))
      await moveLinksOut(w, keys)
    },
  })
  return {
    ready: store.ready,
    view: store.view,
    query: (index, at) => store.query(index, at),
    get: (id, w) => store.get(id, w),
    async put(link, w) {
      await store.apply(link.id, (saved) => (saved ? undefined : link), w)
    },
    apply: (id, event, w) =>
      store.apply(id, (link) => (link ? paylinkTransition(link, event) : undefined), w),
  }
}
