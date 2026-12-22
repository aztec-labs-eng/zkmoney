/**
 * Storage migration: the moves older builds read on the first run and deposit L1 logged under the
 * move's escrow and commitment, which anyone can log first (ZKM-2143). Remove when no supported
 * build older than the one that writes `acct/moves` v3 remains.
 */
import { unboundMove, type MovePhase, type MoveRecord } from "../engine/moves/moveTransition"
import type { Database, Write } from "../engine/store/database"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"

const SEARCHING: ReadonlySet<MovePhase> = new Set(["burned", "released"])
const DEPOSITED: ReadonlySet<MovePhase> = new Set(["depositSeen", "claimed"])

export async function flagUnboundMoves(
  db: Pick<Database, "range">,
  w: Write,
  records: string,
): Promise<void> {
  for (const [key, text] of await db.range(records)) {
    const move = decodeRecord(text) as MoveRecord
    if (SEARCHING.has(move.phase)) w.put(key, encodeRecord(unboundMove(move)))
    const retired = move.deposit !== undefined && move.deposit.messageKey === undefined
    if (DEPOSITED.has(move.phase) && !retired) w.put(key, encodeRecord({ ...move, rebind: true }))
  }
}
