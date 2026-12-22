/**
 * Storage migration: older builds' transfer rows, from the legacy blob or the `activity` store.
 * Remove when no supported build older than the one that writes `acct/transfers` v5 remains and
 * the rollup migration (ZKM-1625) reads no legacy rows.
 */
import type { PaylinkTransaction, Transaction } from "../types/transactions"
import type { TokenInTxService } from "../types/tokens"
import type { Database, Write } from "../engine/store/database"
import { WalletError, type Failure } from "../engine/errors"
import { moveLinksOut } from "../engine/paylinks/paylinks"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"
import { transferTransition } from "../engine/transfers/transferTransition"
import { dropDisplayAmount, floatToAtomic } from "./displayAmounts"
import { ACCOUNT_STORAGE_KEY, TRANSACTIONS_STORAGE_KEY } from "../core/storages/constants"

export const ACTIVITY = "acct/activity"
const ACTIVITY_VERSION = "acct/meta/activity"

const INTERRUPTED_TEXTS: ReadonlySet<string> = new Set([
  "This payment was interrupted before it was sent. The amount is still in your balance.",
  "The tab closed before it was sent. The amount is still in your balance.",
  "The tab closed before the link was funded. The amount is still in your balance.",
  "The tab closed before your claim was sent. The link can still be claimed.",
  "The tab closed before it was sent.",
])

type LegacyRow = Omit<Transaction, "id" | "amountAtomic" | "failure"> & {
  queueId?: string
  error?: string
  amountAtomic?: string
}

export function legacyRows(get: (key: string) => string | null | undefined): object[] {
  const own = get(TRANSACTIONS_STORAGE_KEY)
  const list =
    own === null || own === undefined
      ? (parse(get(ACCOUNT_STORAGE_KEY)) as { transactions?: unknown } | null)?.transactions
      : parse(own)
  return Array.isArray(list) ? list.filter((row) => typeof row === "object" && row !== null) : []
}

function parse(raw: string | null | undefined): unknown {
  if (raw === null || raw === undefined) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

export function legacyRow(row: object, index: number): Transaction {
  return convert(row as LegacyRow, index)
}

function convert(legacy: LegacyRow, index: number): Transaction {
  const { queueId, error, amountAtomic, ...row } = legacy
  const operationId = row.operationId ?? queueId
  const txHash = row.txHash ?? ""
  const id = (
    operationId ?? (txHash ? txHash.toLowerCase() : `legacy-${row.timestamp}-${index}`)
  ).replaceAll("/", "_")
  const token = (row as { token?: TokenInTxService & { amount: number } }).token
  const atomic =
    amountAtomic !== undefined
      ? BigInt(amountAtomic)
      : token && !token.hasUnknownAmount
      ? floatToAtomic(token.amount, token.decimals)
      : 0n
  const converted = {
    ...row,
    id,
    txHash,
    ...(operationId ? { operationId } : {}),
    amountAtomic: atomic,
    ...(error ? { failure: failureOf(error) } : {}),
  } as Transaction
  return dropDisplayAmount(withFlavor(converted))
}

function failureOf(error: string): Failure {
  return INTERRUPTED_TEXTS.has(error)
    ? { code: "tx.interrupted" }
    : { code: "tx.failed", detail: error }
}

function withFlavor(row: Transaction): Transaction {
  const link = row as PaylinkTransaction
  if (typeof link.emailPaymentAction !== "string" || link.flavor !== undefined) return row
  const email = typeof link.to === "string" && /^[^@\s]+@[^@\s]+$/.test(link.to)
  return { ...link, flavor: email ? "email" : "direct" }
}

async function moveActivity(
  db: Database,
  prefix: string,
  w: Write,
): Promise<{ from: number | undefined; ids: string[] }> {
  const [saved, build] = await w.getMany([ACTIVITY_VERSION, `${ACTIVITY_VERSION}.build`])
  const at = build === undefined ? saved : String((JSON.parse(build) as { to: number }).to)
  if (at === undefined) return { from: undefined, ids: [] }
  const rows = await db.range(`${ACTIVITY}/`)
  for (const [key, raw] of rows) {
    w.put(`${prefix}${key.slice(ACTIVITY.length)}`, raw)
    w.remove(key)
  }
  for (const [key] of await db.range(`${ACTIVITY}.i/`)) w.remove(key)
  w.remove(ACTIVITY_VERSION)
  w.remove(`${ACTIVITY_VERSION}.build`)
  return { from: Number(at), ids: rows.map(([key]) => key.slice(ACTIVITY.length + 1)) }
}

export async function migrateTransfers(
  saved: number | undefined,
  w: Write,
  { db, prefix, now }: { db: Database; prefix: string; now: () => number },
): Promise<void> {
  if (saved === 5 || saved === 6 || saved === 7) {
    for (const [key, raw] of await db.range(`${prefix}/`)) {
      const row = decodeRecord(raw) as Transaction
      const seen = saved === 7 ? row : transferTransition(row, demoteSeen(now())) ?? row
      const next = dropDisplayAmount(seen)
      if (next !== row) w.put(key, encodeRecord(next))
    }
    return
  }
  if (saved !== undefined) throw new WalletError("invariant", `transfers: unknown version ${saved}`)
  const moved = await moveActivity(db, prefix, w)
  const { from } = moved
  if (from !== undefined && from !== 1 && from !== 2 && from !== 3 && from !== 4)
    throw new WalletError("invariant", `activity: unknown version ${from}`)
  const ids = new Set(moved.ids)
  for (const [key] of await db.range(`${prefix}/`)) ids.add(key.slice(prefix.length + 1))
  if (from === undefined) {
    const [own, account] = await w.getMany([TRANSACTIONS_STORAGE_KEY, ACCOUNT_STORAGE_KEY])
    const legacy = new Map<string, string | undefined>([
      [TRANSACTIONS_STORAGE_KEY, own],
      [ACCOUNT_STORAGE_KEY, account],
    ])
    const rows = new Map<string, Transaction>()
    legacyRows((key) => legacy.get(key)).forEach((row, i) => {
      const converted = legacyRow(row, i)
      rows.set(converted.id, converted)
    })
    const fresh = [...rows.keys()]
    const saved = await w.getMany(fresh.map((id) => `${prefix}/${id}`))
    fresh.forEach((id, i) => {
      if (saved[i] !== undefined) return
      w.put(`${prefix}/${id}`, encodeRecord(rows.get(id)))
      ids.add(id)
    })
  }
  await moveLinksOut(w, [...ids])
  const keys = [...ids].map((id) => `${prefix}/${id}`)
  const rows = await w.getMany(keys)
  rows.forEach((raw, i) => {
    const row = raw === undefined ? undefined : (decodeRecord(raw) as Transaction)
    if (!row) return
    const settled =
      row.operationId && !row.txHash
        ? transferTransition(row, { type: "interrupted" })
        : transferTransition(row, demoteSeen(now()))
    const next = dropDisplayAmount(settled ?? row)
    if (next !== row) w.put(keys[i], encodeRecord(next))
  })
}

const demoteSeen = (at: number) => ({ type: "demoteSeen", at } as const)
