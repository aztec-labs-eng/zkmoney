/**
 * Storage migration: the previous account's move chunk, which older builds kept by its hash. Remove
 * when no supported build older than the one that writes `acct/previousAccount` v2 remains
 * (ZKM-1992).
 */
import { MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { Write } from "../engine/store/database"
import { WalletError } from "../engine/errors"
import type { OperationRecord } from "../engine/operations/operationTransition"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"

const OPERATIONS = "acct/operations"

export async function migratePreviousAccount(
  from: number | undefined,
  w: Write,
  key: string,
): Promise<void> {
  if (from === undefined) return
  if (from !== 1) throw new WalletError("invariant", `previousAccount: unknown version ${from}`)
  const raw = await w.get(key)
  if (raw === undefined) return
  const saved = decodeRecord(raw) as { move?: Record<string, unknown> } | null
  const move = saved?.move
  const { txHash, ...kept } = move ?? {}
  if (typeof txHash !== "string" || typeof kept.expiresAtMs !== "number") return
  const operationId = `legacy-${txHash}`
  const op: OperationRecord = {
    operationId,
    flow: "backup-move",
    summary: "",
    background: true,
    state: "sent",
    startedAt: kept.expiresAtMs - MAX_TX_LIFETIME_MS,
    txHash,
  }
  w.put(`${OPERATIONS}/${operationId}`, encodeRecord(op))
  w.put(key, encodeRecord({ ...saved, move: { ...kept, operationId } }))
}
