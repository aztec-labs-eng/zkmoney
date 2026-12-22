/**
 * Storage migration: older builds' operations, from the page-wide blob or a version 1 to 3 store.
 * Remove when no supported build older than the one that writes `acct/operations` v4 remains.
 */
import type { ErrorCode } from "@obsidion/core/errors"
import type { Database, Write } from "../engine/store/database"
import { WalletError } from "../engine/errors"
import type { OperationRecord } from "../engine/operations/operationTransition"
import { paylinkWindowRevert } from "../engine/paylinks/claims"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"
import { dropDisplayAmount } from "./displayAmounts"

type SavedOperation = OperationRecord & { error?: string }

export const OPERATIONS_STORAGE_KEY = "@obsidion/operations"

const STATES: ReadonlySet<unknown> = new Set(["local", "sent", "settled", "failed"])

const FIELDS: Record<string, { type: string; required?: true }> = {
  operationId: { type: "string", required: true },
  flow: { type: "string", required: true },
  summary: { type: "string", required: true },
  startedAt: { type: "number", required: true },
  scope: { type: "string" },
  parent: { type: "string" },
  resumable: { type: "boolean" },
  background: { type: "boolean" },
  provingStartedAt: { type: "number" },
  handedOffAt: { type: "number" },
  txHash: { type: "string" },
  error: { type: "string" },
  cause: { type: "string" },
  endedAt: { type: "number" },
  readAt: { type: "number" },
  dismissedAt: { type: "number" },
}

const isShipped = (r: Record<string, unknown>) =>
  STATES.has(r.state) &&
  (r.cause === undefined || r.cause === "interrupted" || r.cause === "dropped") &&
  Object.entries(FIELDS).every(([key, { type, required }]) =>
    r[key] === undefined || (key === "scope" && r[key] === null)
      ? !required
      : typeof r[key] === type,
  )

const unreadable = (detail: string) => new WalletError("unknown", `operations: ${detail}`)

const REGISTERED_RAIL_FLOWS: ReadonlySet<string> = new Set([
  "send",
  "withdraw",
  "paylink-create",
  "deposit",
  "request-link",
])

function legacyFailureCode(flow: string, error: string): ErrorCode | undefined {
  const window = flow === "paylink-claim" ? paylinkWindowRevert(error) : undefined
  if (window) return window === "notOpen" ? "paylink.windowNotOpen" : "paylink.windowClosed"
  if (/insufficient fee payer balance/i.test(error)) return "sponsorship.paused"
  if (/gas settings exceed whitelist max_fee/i.test(error)) return "sponsorship.feesTooHigh"
  if (REGISTERED_RAIL_FLOWS.has(flow) && /allowance exhausted/i.test(error))
    return "sponsorship.allowanceExhausted"
}

function coded(record: SavedOperation): OperationRecord {
  if (record.error === undefined) return record
  const { error, ...rest } = record
  const code = legacyFailureCode(rest.flow, error)
  return code ? { ...rest, failure: { code } } : rest
}

function legacyOperations(raw: string | undefined, scope: string | null): SavedOperation[] {
  if (raw === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw unreadable("the saved operations do not parse")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw unreadable("the saved operations are not a record map")
  return Object.values(parsed as Record<string, unknown>).flatMap((value) => {
    if (!value || typeof value !== "object" || !isShipped(value as Record<string, unknown>))
      throw unreadable("a saved operation is not one")
    const r = value as SavedOperation & { scope?: string | null }
    if ((r.scope ?? null) !== scope) return []
    const record: SavedOperation & { scope?: string | null } = { ...r }
    delete record.scope
    return [record]
  })
}

async function carried(
  db: Pick<Database, "range">,
  w: Pick<Write, "get">,
  records: readonly SavedOperation[],
): Promise<SavedOperation[]> {
  const burns = new Map(
    (await db.range("acct/withdrawals/")).flatMap(([, raw]) => {
      const burn = decodeRecord(raw) as { operationId?: string; l2TxHash?: string }
      return burn.operationId && burn.l2TxHash ? [[burn.operationId, burn.l2TxHash] as const] : []
    }),
  )
  return Promise.all(
    records.map(async (r) => {
      if (r.state !== "local") return r
      const raw = await w.get(`acct/transfers/${r.operationId}`)
      const row = raw === undefined ? undefined : (decodeRecord(raw) as { txHash?: string })
      const txHash = row?.txHash || burns.get(r.operationId)
      return txHash ? { ...r, state: "sent" as const, txHash } : r
    }),
  )
}

export async function migrateOperations(
  from: number | undefined,
  w: Write,
  {
    db,
    prefix,
    legacy,
  }: { db: Database; prefix: string; legacy?: { db: Pick<Database, "get">; scope: string | null } },
): Promise<void> {
  if (from === 1 || from === 2 || from === 3) {
    const saved = (await db.range(`${prefix}/`)).map(
      ([, raw]) => decodeRecord(raw) as SavedOperation,
    )
    const read = from === 1 ? await carried(db, w, saved) : saved
    const next = (from === 3 ? read : read.map(coded)).map(withoutDisplay)
    next.forEach((record, i) => {
      if (record !== saved[i]) w.put(`${prefix}/${record.operationId}`, encodeRecord(record))
    })
    return
  }
  if (from !== undefined) throw new WalletError("invariant", `operations: unknown version ${from}`)
  if (!legacy) return
  const raw = await legacy.db.get(OPERATIONS_STORAGE_KEY)
  for (const record of await carried(db, w, legacyOperations(raw, legacy.scope)))
    w.put(`${prefix}/${record.operationId}`, encodeRecord(withoutDisplay(coded(record))))
}

function withoutDisplay(record: OperationRecord): OperationRecord {
  if (!record.kind) return record
  const payload = dropDisplayAmount(record.payload)
  return payload === record.payload ? record : ({ ...record, payload } as OperationRecord)
}
