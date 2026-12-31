/**
 * Storage migration: the Savings moves older builds ran through a Sky escrow. No pass settles one
 * still open, so it ends as failed, which `replayPass` can reopen from its burn. Remove when no
 * supported build older than the one that writes `acct/moves` v4 remains.
 */
import { isMoveSettled, type MoveRecord } from "../engine/moves/moveTransition"
import type { Database, Write } from "../engine/store/database"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"

/** Whether an older build ran the move through a Sky escrow. */
export const ranOnEscrow = (move: MoveRecord): boolean =>
  (move as MoveRecord & { rail?: unknown }).rail === "skyEscrow"

/** Ends every open escrow move under `records` as failed, and drops a settled one's `rebind`. */
export async function endEscrowMoves(
  db: Pick<Database, "range">,
  w: Write,
  records: string,
): Promise<void> {
  for (const [key, text] of await db.range(records)) {
    const { rebind, ...move } = decodeRecord(text) as MoveRecord
    if (!ranOnEscrow(move)) continue
    if (!isMoveSettled(move)) {
      const failure = { code: "withdrawal.failed" } as const
      w.put(key, encodeRecord({ ...move, phase: "failed", failure, endTime: move.startTime }))
    } else if (rebind) w.put(key, encodeRecord(move))
  }
}
