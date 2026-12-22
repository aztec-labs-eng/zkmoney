/**
 * Storage migration: the moves older builds read on the first run and deposit L1 logged under the
 * move's escrow and commitment, which anyone can log first (ZKM-2143). Remove when no supported
 * build older than the one that writes `acct/moves` v3 remains.
 */
import { unboundMove, type MovePhase, type MoveRecord } from "../engine/moves/moveTransition"
import type { Database, Write } from "../engine/store/database"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"
import { ranOnEscrow } from "./escrowMoves"

const SEARCHING: ReadonlySet<MovePhase> = new Set(["burned", "released"])
const DEPOSITED: ReadonlySet<MovePhase> = new Set(["depositSeen", "claimed"])

/**
 * Reads again every move under `records` that an older build searched L1 for. A move it had not
 * seen deposited searches again from its burn on, since its cursor may have passed the release it
 * did not bind. A move it saw deposited is flagged to rebind, and keeps its deposit until L1 shows
 * another one bound to its release. A retired rollup's move, whose deposit has no message key,
 * settled on that rollup and stays as it is, as does a move through a Sky escrow.
 */
export async function flagUnboundMoves(
  db: Pick<Database, "range">,
  w: Write,
  records: string,
): Promise<void> {
  for (const [key, text] of await db.range(records)) {
    const move = decodeRecord(text) as MoveRecord
    if (ranOnEscrow(move)) continue
    if (SEARCHING.has(move.phase)) w.put(key, encodeRecord(unboundMove(move)))
    const retired = move.deposit !== undefined && move.deposit.messageKey === undefined
    if (DEPOSITED.has(move.phase) && !retired) w.put(key, encodeRecord({ ...move, rebind: true }))
  }
}
