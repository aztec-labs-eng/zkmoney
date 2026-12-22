import { DEFAULT_CONTRACTS, PaylinkActionEnum, QueueStatus } from "@obsidion/core/constants"
import { decodePaylinkInline, type PaylinkParams } from "@obsidion/sdk"
import { keccak256, toBytes } from "viem"
import type { PaylinkTransaction, Transaction } from "../../types/transactions"
import type { Database, Write } from "../store/database"
import { WalletError } from "../errors"
import {
  operationIndex,
  withOperation,
  type Funding,
  type OperationIndex,
} from "../operations/operations"
import type { OperationRecord } from "../operations/operationTransition"
import { paylinkTransition, type PaylinkEvent, type PaylinkRecord } from "./paylinkTransition"
import {
  decodeRecord,
  encodeRecord,
  loadRecords,
  persistentStore,
  timeKey,
  type IndexRange,
  type RecordSet,
} from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"
import { carryFailedFundings } from "../../storageMigrations/paylinks"
import { removeDeadKeys } from "../../storageMigrations/deadKeys"
import { dropDisplayAmounts } from "../../storageMigrations/displayAmounts"

export function linkIdentity(paylinkType: string, secret: string): string {
  return keccak256(toBytes(["paylink-withdrawal-v2", paylinkType, secret].join(":")))
}

const typeOf = (flavor: PaylinkRecord["flavor"]) =>
  flavor === "email" ? DEFAULT_CONTRACTS.paylinkEmail : DEFAULT_CONTRACTS.paylinkDirect

export const linkRollup = (params: Pick<PaylinkParams, "chainId" | "rollupVersion">) =>
  `${params.chainId}:${params.rollupVersion}`

export const linkId = (flavor: PaylinkRecord["flavor"], secret: string, rollup: string) =>
  keccak256(toBytes(["paylink-record-v1", typeOf(flavor), secret, rollup].join(":")))

export const linkIdFor = (params: PaylinkParams) =>
  linkId(
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct",
    params.secret.toString(),
    linkRollup(params),
  )

export function linkIdOf(
  link: Pick<PaylinkRecord, "flavor" | "payToEmailSecret" | "paylink" | "networkId">,
): string {
  const params = link.paylink ? urlParams(link.paylink) : undefined
  const rollup = params ? linkRollup(params) : link.networkId?.toLowerCase() ?? ""
  return linkId(link.flavor, link.payToEmailSecret, rollup)
}

export type PaylinkIndex = "hash" | "open" | "claimed" | "operation"

const PREFIX = "acct/paylinks"
const TRANSFERS = "acct/transfers"
export const OPEN = "open"
const OPEN_ROW = "1"

const lower = (value: string | undefined) =>
  value && !value.includes("/") ? [value.toLowerCase()] : []

const INDEXES: Record<PaylinkIndex, (link: PaylinkRecord) => readonly string[]> = {
  hash: (link) => [...new Set([...lower(link.txHash), ...lower(link.refundTxHash)])],
  open: (link) => (!link.isClaimed && !link.isRefunded && !link.isMigrated ? [OPEN] : []),
  claimed: (link) => (link.claimedAt !== undefined ? [timeKey(link.claimedAt)] : []),
  operation: (link) => lower(link.operationId),
}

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

type CreatedRow = PaylinkTransaction & { payToEmailSecret: string }

function urlParams(url: string): PaylinkParams | undefined {
  try {
    return decodePaylinkInline(url.slice(url.indexOf("#") + 1))
  } catch {
    return undefined
  }
}

function createdLink(row: Transaction): CreatedRow | undefined {
  const tx = row as PaylinkTransaction
  if (tx.emailPaymentAction !== PaylinkActionEnum.PAY) return undefined
  if (tx.payToEmailSecret) return tx as CreatedRow
  const params = tx.paylink ? urlParams(tx.paylink) : undefined
  if (!params) return undefined
  const flavor = params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
  return { ...tx, payToEmailSecret: params.secret.toString(), flavor }
}

export function recordOf(row: CreatedRow, id = linkIdOf(row)): PaylinkRecord {
  const link: Record<string, unknown> = {
    id,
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
    if (value !== undefined) link[field] = value
  }
  return link as PaylinkRecord
}

export function fundingOf<T extends Transaction>(row: T): T {
  const out: Record<string, unknown> = { ...row }
  for (const field of LINK_FIELDS) delete out[field]
  return out as T
}

const merged = (kept: PaylinkRecord, other: PaylinkRecord): PaylinkRecord =>
  ({
    ...other,
    ...Object.fromEntries(Object.entries(kept).filter(([, v]) => v !== undefined)),
  } as PaylinkRecord)

const recordKey = (id: string) => `${PREFIX}/${id}`

const entries = (link: PaylinkRecord) =>
  (Object.entries(INDEXES) as [PaylinkIndex, typeof INDEXES.hash][]).flatMap(([index, values]) =>
    values(link).map((value) => `${PREFIX}.i/${index}/${value}/${link.id}`),
  )

function stage(w: Write, link: PaylinkRecord, before?: PaylinkRecord): void {
  w.put(recordKey(link.id), encodeRecord(link))
  const next = new Set(entries(link))
  for (const key of before ? entries(before) : []) if (!next.has(key)) w.remove(key)
  for (const key of next) w.put(key, "")
}

async function file(w: Write, rows: readonly Transaction[]): Promise<Set<string>> {
  const links = new Map<string, PaylinkRecord>()
  const created = rows.flatMap((r) => createdLink(r) ?? [])
  for (const row of created) {
    const link = recordOf(row)
    const seen = links.get(link.id)
    links.set(link.id, seen ? merged(seen, link) : link)
  }
  const ids = [...links.keys()]
  await carryFailedFundings(w, created)
  const saved = await w.getMany(ids.map(recordKey))
  ids.forEach((id, i) => {
    const raw = saved[i]
    const before = raw === undefined ? undefined : (decodeRecord(raw) as PaylinkRecord)
    const link = before ? merged(before, links.get(id)!) : links.get(id)!
    if (!before || encodeRecord(link) !== raw) stage(w, link, before)
  })
  return new Set(ids)
}

export async function moveLinksOut(w: Write, ids: readonly string[]): Promise<void> {
  const raws = await w.getMany(ids.map((id) => `${TRANSFERS}/${id}`))
  const rows = raws.flatMap((raw) => (raw === undefined ? [] : [decodeRecord(raw) as Transaction]))
  await file(w, rows)
  for (const row of rows.flatMap((r) => createdLink(r) ?? [])) {
    w.put(`${TRANSFERS}/${row.id}`, encodeRecord(fundingOf(row)))
    const index = `${TRANSFERS}.i`
    w.remove(`${index}/link/${row.payToEmailSecret.toLowerCase()}/${row.id}`)
    w.remove(`${index}/open/${OPEN_ROW}/${row.id}`)
    if (row.claimedAt !== undefined)
      w.remove(`${index}/claimed/${timeKey(row.claimedAt)}/${row.id}`)
    if (row.refundTxHash && row.refundTxHash.toLowerCase() !== row.txHash.toLowerCase())
      w.remove(`${index}/hash/${row.refundTxHash.toLowerCase()}/${row.id}`)
  }
}

const isKey = (key: string | undefined): key is string => !!key

export const fundingKeys = (links: readonly PaylinkRecord[]): ReadonlySet<string> =>
  new Set(links.flatMap((l) => [l.txHash && l.txHash.toLowerCase(), l.operationId].filter(isKey)))

export const isLinkFunding = (tx: Transaction, funded: ReadonlySet<string>) =>
  (!!tx.txHash && funded.has(tx.txHash.toLowerCase())) ||
  (!!tx.operationId && funded.has(tx.operationId))

export interface Paylinks {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<PaylinkRecord>>
  where(index: PaylinkIndex, at: string | IndexRange): ReadonlyStore<RecordSet<PaylinkRecord>>
  get(id: string, w?: Write): Promise<PaylinkRecord | undefined>
  byHash(txHash: string, w?: Write): Promise<PaylinkRecord | undefined>
  remove(id: string, w: Write): Promise<void>
  put(link: PaylinkRecord, w?: Write): Promise<void>
  apply(id: string, event: PaylinkEvent, w?: Write): Promise<PaylinkRecord | undefined>
}

export function createPaylinks({
  db,
  transfers,
}: {
  db: Database
  transfers: { ready: Promise<void> }
}): Paylinks {
  const store = persistentStore<PaylinkRecord, PaylinkIndex>(db, {
    prefix: PREFIX,
    version: 3,
    id: (link) => link.id,
    indexes: INDEXES,
    load: "all",
    after: transfers.ready,
    async migrate(from, w) {
      if (from !== undefined && from !== 1 && from !== 2)
        throw new WalletError("invariant", `paylinks: unknown version ${from}`)
      if (from !== 2) await removeDeadKeys(db, w)
      await dropDisplayAmounts(db, w, PREFIX)
    },
  })
  return {
    ready: store.ready,
    view: store.view,
    where: (index, at) => store.where(index, at),
    get: (id, w) => store.get(id, w),
    async byHash(txHash, w) {
      const hash = txHash.toLowerCase()
      const ids = (await loadRecords(store.where("hash", hash))).map((link) => link.id)
      const links = await Promise.all(ids.map((id) => store.get(id, w)))
      return links.find((link) => link && INDEXES.hash(link).includes(hash))
    },
    async remove(id, w) {
      const link = await store.get(id, w)
      if (link?.txHash) throw new WalletError("invariant", "paylinks: a funded link is kept")
      await store.remove(id, w)
    },
    async put(link, w) {
      await store.apply(link.id, (saved) => (saved ? undefined : link), w)
    },
    apply: (id, event, w) =>
      store.apply(id, (link) => (link ? paylinkTransition(link, event) : undefined), w),
  }
}

const STATUS: Record<Funding, Pick<Transaction, "status" | "detailedStatus">> = {
  unsent: { status: "failed", detailedStatus: QueueStatus.FAILED },
  local: { status: "pending", detailedStatus: QueueStatus.PENDING },
  sent: { status: "pending", detailedStatus: QueueStatus.MINING },
  settled: { status: "success", detailedStatus: QueueStatus.SUCCESS },
  failed: { status: "failed", detailedStatus: QueueStatus.FAILED },
}

const ROW_FIELDS = [
  "status",
  "detailedStatus",
  "progress",
  "startTime",
  "endTime",
  "failure",
  "tier",
  "blockNumber",
  "blockHash",
] as const

export function legacyLinkRows(
  rows: readonly Transaction[],
  links: readonly PaylinkRecord[],
  ops: OperationIndex,
): Transaction[] {
  const byHash = new Map(links.flatMap((l) => (l.txHash ? [[l.txHash.toLowerCase(), l]] : [])))
  const shown = new Set<string>()
  const linked = (link: PaylinkRecord, row?: Transaction): Transaction => {
    shown.add(link.id)
    const { op, funding } = withOperation(link, ops)
    const kept = row
      ? Object.fromEntries(ROW_FIELDS.flatMap((f) => (row[f] === undefined ? [] : [[f, row[f]]])))
      : {}
    const status = op || !row ? { ...kept, ...STATUS[funding], progress: 100 } : kept
    return {
      ...link,
      ...status,
      id: row?.id ?? (link.txHash ? link.txHash.toLowerCase() : link.id),
      txHash: link.txHash ?? "",
      action: PaylinkActionEnum.PAY,
      emailPaymentAction: PaylinkActionEnum.PAY,
    } as PaylinkTransaction
  }
  const out = rows.map((row) => {
    const link = row.txHash ? byHash.get(row.txHash.toLowerCase()) : undefined
    return link && !shown.has(link.id) ? linked(link, row) : row
  })
  return [...out, ...links.filter((link) => !shown.has(link.id)).map((link) => linked(link))]
}

export async function linkedActivity(
  transfers: { all(): Promise<readonly Transaction[]> },
  paylinks: Pick<Paylinks, "view">,
  operations: { view: ReadonlyStore<RecordSet<OperationRecord>> },
): Promise<Transaction[]> {
  const [rows, links, ops] = await Promise.all([
    transfers.all(),
    loadRecords(paylinks.view),
    loadRecords(operations.view),
  ])
  return legacyLinkRows(rows, links, operationIndex(ops))
}
