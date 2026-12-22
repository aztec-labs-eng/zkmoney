/**
 * Storage migration: the backup rotations older builds saved. Version 1 carried them out of one
 * `RecordStorage` blob, and version 2 hands each send's state and hash to its Operation. Remove when
 * no supported build older than the one that writes `acct/backupRotations` v2 remains (ZKM-1992).
 */
import { MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { Database, Write } from "../engine/store/database"
import { WalletError } from "../engine/errors"
import type { OperationRecord } from "../engine/operations/operationTransition"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"
import { carryRecordBlob } from "./recordBlob"

export const BACKUP_ROTATION_KEY = "obsidion_backup_rotation"

const OPERATIONS = "acct/operations"
const WITHDRAWALS = "acct/withdrawals"

type Saved = Record<string, unknown>

const isObj = (v: unknown): v is Saved => typeof v === "object" && v !== null && !Array.isArray(v)

export async function migrateBackupRotations<R>(
  from: number | undefined,
  w: Write,
  store: { prefix: string; id(record: R): string },
  rows: {
    db: Pick<Database, "range">
    toRecord(value: unknown, key: string): R
    reads(value: unknown, key: string): boolean
  },
): Promise<void> {
  if (from === undefined) {
    const blob: [unknown, string][] = []
    await carryRecordBlob(
      w,
      BACKUP_ROTATION_KEY,
      store,
      (value, key) => void blob.push([value, key]),
    )
    for (const [value, key] of blob) {
      const [next, ops] = await carried(w, value)
      const record = rows.toRecord(next, key)
      w.put(`${store.prefix}/${store.id(record)}`, encodeRecord(record))
      for (const op of ops) w.put(`${OPERATIONS}/${op.operationId}`, encodeRecord(op))
    }
    return
  }
  if (from !== 1) throw new WalletError("invariant", `backupRotations: unknown version ${from}`)
  for (const [key, raw] of await rows.db.range(`${store.prefix}/`)) {
    const [next, ops] = await carried(w, decodeRecord(raw))
    if (!rows.reads(next, key.slice(store.prefix.length + 1))) continue
    w.put(key, encodeRecord(next))
    for (const op of ops) w.put(`${OPERATIONS}/${op.operationId}`, encodeRecord(op))
  }
}

async function carried(w: Write, value: unknown): Promise<[unknown, OperationRecord[]]> {
  if (!isObj(value)) return [value, []]
  const ops: OperationRecord[] = []
  const sends = (list: unknown) => (Array.isArray(list) ? list.map((s) => sendOf(s, ops)) : list)
  const next: Saved = { ...value }
  if (Array.isArray(value.fundings))
    next.fundings = await Promise.all(value.fundings.map((f) => fundingOf(w, f, ops)))
  if (isObj(value.publish)) next.publish = publishOf(value.publish)
  if (isObj(value.move) && Array.isArray(value.move.runs)) {
    const runs = value.move.runs.map((run) =>
      isObj(run) ? { ...run, chunks: sends(run.chunks) } : run,
    )
    next.move = { ...value.move, runs }
  }
  if (isObj(value.refunds)) next.refunds = { ...value.refunds, links: sends(value.refunds.links) }
  return [next, ops]
}

function publishOf({ txHash: _txHash, history, ...kept }: Saved): Saved {
  if (!Array.isArray(history)) return { ...kept, history }
  return {
    ...kept,
    history: history.map((h) => {
      if (!isObj(h)) return h
      const { txHash: _hash, ...rest } = h
      return rest
    }),
  }
}

function sendOf(send: unknown, ops: OperationRecord[]): unknown {
  if (!isObj(send)) return send
  const { state, claim: _claim, txHash, ...kept } = send
  switch (state) {
    case "planned":
    case "claimed":
      return kept
    case "mined":
      return { ...kept, checkpointed: true }
    case "skipped":
      return { ...kept, skipped: true }
    case "submitted":
    case "included": {
      if (typeof txHash !== "string") return send
      const operationId = `legacy-${txHash}`
      ops.push({ ...operation(operationId, "backup-move", txHash, startOf(kept)), state: "sent" })
      return { ...kept, operationId }
    }
    default:
      return send
  }
}

async function fundingOf(w: Write, funding: unknown, ops: OperationRecord[]): Promise<unknown> {
  if (!isObj(funding) || typeof funding.localId !== "string") return funding
  const { txHash, sentAt, outcome, ...kept } = funding
  const raw = await w.get(`${WITHDRAWALS}/${funding.localId.toLowerCase()}`)
  const row = raw === undefined ? undefined : (decodeRecord(raw) as Saved | null)
  const hash = typeof txHash === "string" ? txHash : undefined
  const operationId =
    typeof row?.operationId === "string"
      ? row.operationId
      : `legacy-${hash ?? String(funding.attemptId)}`
  switch (outcome) {
    case "mined":
    case "swept":
      return { ...kept, operationId, outcome }
    case "never-sent": {
      const { session: _session, expiresAtMs: _expiresAtMs, ...rest } = kept
      return { ...rest, operationId }
    }
    case "pending":
    case "reverted":
    case "dead": {
      if (hash && (await w.get(`${OPERATIONS}/${operationId}`)) === undefined) {
        const at = typeof sentAt === "number" ? sentAt : startOf(kept)
        const op = operation(operationId, "withdraw", hash, at)
        if (outcome === "pending") ops.push({ ...op, state: "sent" })
        else
          ops.push({
            ...op,
            state: "failed",
            endedAt: at,
            ...(outcome === "dead" && { cause: "dropped" }),
          })
      }
      return { ...kept, operationId, ...(outcome !== "pending" && { outcome }) }
    }
    default:
      return funding
  }
}

const operation = (operationId: string, flow: string, txHash: string, startedAt: number) => ({
  operationId,
  flow,
  summary: "",
  background: true,
  startedAt,
  txHash,
})

const startOf = ({ expiresAtMs }: Saved) =>
  typeof expiresAtMs === "number" ? expiresAtMs - MAX_TX_LIFETIME_MS : 0
