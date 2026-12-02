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

/**
 * Version 2 names a chunk's Operation in place of its hash. A chunk version 1 saved in flight takes
 * a `sent` Operation with that hash, in the background since no page of this build runs it, so the
 * chain settles it and the move reads its fate as before. A record that does not read as version 1
 * stays as saved, so its read fails as it did.
 */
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
    // Its start as far as its expiry tells: the expiry was capped at the send's lifetime.
    startedAt: kept.expiresAtMs - MAX_TX_LIFETIME_MS,
    txHash,
  }
  w.put(`${OPERATIONS}/${operationId}`, encodeRecord(op))
  w.put(key, encodeRecord({ ...saved, move: { ...kept, operationId } }))
}
