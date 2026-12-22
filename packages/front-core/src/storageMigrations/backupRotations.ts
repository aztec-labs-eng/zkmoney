/**
 * Storage migration: the backup rotations older builds saved. Version 1 carried them out of one
 * `RecordStorage` blob, version 2 hands each send's state and hash to its Operation, and version 3
 * gives a rotation whose account records hold a public key the zero shared secret commitment in its
 * place, and parks the rotation when it has not finished.
 * Remove when no supported build older than the one that writes `acct/backupRotations` v3 remains
 * (ZKM-1992, ZKM-2813).
 */
import { MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { Hex } from "viem"
import type { BackupRotationPhase, BackupRotationRecord } from "../engine/backup/backupRotations"
import { rotationTransition } from "../engine/backup/rotationTransition"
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

/**
 * Version 3, from version 2's rows, or through version 2 from version 1's rows or the blob before
 * them. Each row takes its new shape and, in the same write, an Operation for each send still in
 * flight. A blob that does not parse, or one record that fails `toRecord`, fails the open with
 * nothing written: a rotation holds funds in flight, and the blob stays for one release. A saved row
 * that `reads` refuses once carried stays as saved and takes no Operation, so its read fails as it
 * did.
 */
export async function migrateBackupRotations(
  from: number | undefined,
  w: Write,
  store: { prefix: string; id(record: BackupRotationRecord): string },
  rows: {
    db: Pick<Database, "range">
    toRecord(value: unknown, key: string): BackupRotationRecord
    reads(value: unknown, key: string): value is BackupRotationRecord
    now(): number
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
      const reshaped = withCommitment(next)
      const record = rows.toRecord(reshaped ?? next, key)
      const saved = reshaped ? reshapedRow(record, rows.now()) : record
      w.put(`${store.prefix}/${store.id(saved)}`, encodeRecord(saved))
      for (const op of ops) w.put(`${OPERATIONS}/${op.operationId}`, encodeRecord(op))
    }
    return
  }
  if (from !== 1 && from !== 2)
    throw new WalletError("invariant", `backupRotations: unknown version ${from}`)
  for (const [key, raw] of await rows.db.range(`${store.prefix}/`)) {
    const [next, ops] = from === 1 ? await carried(w, decodeRecord(raw)) : [decodeRecord(raw), []]
    const reshaped = withCommitment(next)
    if (from === 2 && !reshaped) continue
    const value = reshaped ?? next
    if (!rows.reads(value, key.slice(store.prefix.length + 1))) continue
    w.put(key, encodeRecord(reshaped ? reshapedRow(value, rows.now()) : value))
    for (const op of ops) w.put(`${OPERATIONS}/${op.operationId}`, encodeRecord(op))
  }
}

/**
 * The commitment a reshaped rotation's records hold: no step checks the records of a corrupt or
 * finished rotation again.
 */
const NO_COMMITMENT: Hex = `0x${"0".repeat(64)}`

/**
 * A row whose rotation's account records hold a public key, each such record with the zero
 * commitment in its place; undefined for a row with no such record.
 */
function withCommitment(value: unknown): Saved | undefined {
  if (!isObj(value) || !isObj(value.rotation)) return undefined
  const { rotation } = value
  const intent = isObj(rotation.intent) ? rotation.intent : undefined
  if (!holdsKey(intent?.record) && !holdsKey(rotation.builtOver)) return undefined
  return {
    ...value,
    rotation: {
      ...rotation,
      ...(intent && { intent: { ...intent, record: committed(intent.record) } }),
      builtOver: committed(rotation.builtOver),
    },
  }
}

const holdsKey = (record: unknown): record is Saved => isObj(record) && "publicKey" in record

function committed(record: unknown): unknown {
  if (!holdsKey(record)) return record
  const { publicKey: _publicKey, ...kept } = record
  return { ...kept, sharedSecretCommitment: NO_COMMITMENT }
}

/** Phases a rotation has finished in. */
const FINISHED: readonly BackupRotationPhase[] = ["done", "recovered"]

/**
 * A reshaped `record`: a finished rotation keeps its phase, and any other one is parked at
 * `corrupt` through its Transition, which stamps the hold at `at`.
 */
const reshapedRow = (record: BackupRotationRecord, at: number): BackupRotationRecord =>
  FINISHED.includes(record.phase)
    ? record
    : rotationTransition(record, {
        type: "parked",
        reason: "corrupt",
        basis: record,
        attemptId: record.attemptId,
        at,
      }) ?? record

/** A version 1 rotation in version 2's shape, with the Operations its sends in flight take. */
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

/** The publish without the hashes the deposit address's broadcast keeps itself. */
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

/**
 * A move send by its saved state: `planned`, or `claimed` with no page behind the claim, plans
 * again; `submitted` and `included` name a `sent` Operation with the hash, which the settle Task
 * settles; `mined` is checkpointed and reads no hash again; a refund `skipped` stays skipped.
 */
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

/**
 * A funding by its saved outcome, naming the withdraw Operation its withdrawal row names, else one
 * after its hash. A `pending`, `reverted` or `dead` send with a hash and no such Operation takes
 * one: `sent`, or `failed` with the hash, `dropped` for a dead one. A `mined`, `swept`,
 * `reverted` or `dead` one keeps its outcome, which only a final read of the chain saved, and a
 * `never-sent` one loses the life and the expiry that would read it pending.
 */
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

/** An Operation no page of this build runs, so it goes in the background. */
const operation = (operationId: string, flow: string, txHash: string, startedAt: number) => ({
  operationId,
  flow,
  summary: "",
  background: true,
  startedAt,
  txHash,
})

/** A send's start as far as its expiry tells, since the expiry is capped at its lifetime. */
const startOf = ({ expiresAtMs }: Saved) =>
  typeof expiresAtMs === "number" ? expiresAtMs - MAX_TX_LIFETIME_MS : 0
