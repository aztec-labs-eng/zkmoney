/**
 * Storage migration: older builds' payment requests, from the legacy blob or an older store. Remove
 * when no supported build older than the one that writes `acct/requests` v5 remains.
 */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { REQUEST_STORAGE_KEY } from "../core/storages/storage-constants"
import type { Database, Reads, Write } from "../engine/store/database"
import { WalletError } from "../engine/errors"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"
import type { RequestStatus, StoredRequest } from "../engine/messaging/requests"
import { declinedIncoming } from "../engine/messaging/requestRetention"
import { floatToAtomic } from "./displayAmounts"
import { LEGACY_UNLISTED_KEY } from "./receiveCodes"

type LegacyRequest = Omit<StoredRequest, "status"> & { status: RequestStatus }

function legacyRequests(raw: string | null): [string, StoredRequest][] {
  if (raw === null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const rows = (parsed as { requests?: unknown })?.requests
  if (!Array.isArray(rows)) return []
  const out = new Map<string, StoredRequest>()
  for (const legacy of rows as LegacyRequest[]) {
    if (typeof legacy?.id !== "string" || out.has(legacy.id)) continue
    const { fulfillmentTxHash, status, ...row } = legacy
    const paid = status === "fulfilled"
    out.set(row.id, {
      ...row,
      status: paid ? "paid" : status,
      kind: row.kind ?? "contact",
      ...(paid && fulfillmentTxHash ? { fulfillmentTxHash } : {}),
    })
  }
  return [...out]
}

async function legacyUnlisted(legacy: Pick<Reads, "get"> | undefined): Promise<Set<string>> {
  const raw = await legacy?.get(LEGACY_UNLISTED_KEY)
  if (raw === undefined) return new Set()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return new Set()
  }
  return new Set(Array.isArray(parsed) ? parsed.map((id) => String(id).toLowerCase()) : [])
}

function withUnlisted(
  records: [string, StoredRequest][],
  unlisted: ReadonlySet<string>,
): [string, StoredRequest][] {
  return records.map(([id, row]) => [
    id,
    unlisted.has(id.toLowerCase()) ? { ...row, unlisted: true } : row,
  ])
}

type SavedRequest = Omit<StoredRequest, "amountAtomic" | "tokenDecimals"> &
  Partial<Pick<StoredRequest, "amountAtomic" | "tokenDecimals">> & { amount?: unknown }

const WALLET_TOKEN_DECIMALS = [DEFAULT_DECIMALS, 6]

function inBaseUnits(row: SavedRequest): StoredRequest {
  const { amount, amountAtomic, tokenDecimals, ...kept } = row
  if (amountAtomic !== undefined) {
    const decimals =
      tokenDecimals ??
      WALLET_TOKEN_DECIMALS.find((d) => floatToAtomic(amount, d).toString() === amountAtomic) ??
      DEFAULT_DECIMALS
    return { ...kept, amountAtomic, tokenDecimals: decimals }
  }
  const decimals = tokenDecimals ?? DEFAULT_DECIMALS
  return {
    ...kept,
    amountAtomic: floatToAtomic(amount, decimals).toString(),
    tokenDecimals: decimals,
  }
}

export async function migrateRequests(
  from: number | undefined,
  w: Write,
  { db, prefix, legacy }: { db: Database; prefix: string; legacy?: Pick<Reads, "get"> },
): Promise<void> {
  if (from !== undefined && from !== 1 && from !== 2 && from !== 3 && from !== 4) {
    throw new WalletError("invariant", `requests: unknown version ${from}`)
  }
  if (from === 4) {
    for (const [key, raw] of await db.range(`${prefix}/`))
      w.put(key, encodeRecord(inBaseUnits(decodeRecord(raw) as SavedRequest)))
    return
  }
  const records =
    from === undefined ? legacyRequests((await w.get(REQUEST_STORAGE_KEY)) ?? null) : []
  for (const [key, raw] of await db.range(`${prefix}/`))
    records.push([key.slice(prefix.length + 1), decodeRecord(raw) as StoredRequest])
  const approved = records.map(([id, row]): [string, StoredRequest] => [
    id,
    row.status === "paid" ? { ...row, payerApproved: true } : row,
  ])
  const upgraded = from === 3 ? records : withUnlisted(approved, await legacyUnlisted(legacy))
  for (const [id, saved] of upgraded) {
    const row = inBaseUnits(saved)
    const kept =
      row.direction === "incoming" && row.status === "declined" ? declinedIncoming(row) : row
    w.put(`${prefix}/${id}`, encodeRecord(kept))
  }
}
