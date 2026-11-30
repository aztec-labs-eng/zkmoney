/**
 * Storage migration: the moves older builds read on the first run and deposit L1 logged under the
 * move's escrow and commitment, which anyone can log first (ZKM-2143). Remove when no supported
 * build older than the one that writes `acct/moves` v3 remains, along with `rebind`, the `rebound`
 * event and the replay's `rebindRail`.
 */
import { unboundMove, type MovePhase, type MoveRecord } from "../engine/moves/moveTransition"
import type { Database, Write } from "../engine/store/database"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"

const UNCLAIMED: ReadonlySet<MovePhase> = new Set(["burned", "released", "depositSeen"])

/**
 * Reads again every move under `records` that an older build bound. One not yet claimed searches
 * again from its burn. A claimed one is flagged to rebind, and keeps its deposit until L1 shows
 * another bound to its release. A retired rollup's move, whose deposit has no message key, settled
 * on that rollup and stays as it is.
 */
export async function flagUnboundMoves(
  db: Pick<Database, "range">,
  w: Write,
  records: string,
): Promise<void> {
  for (const [key, text] of await db.range(records)) {
    const move = decodeRecord(text) as MoveRecord
    if (move.deposit !== undefined && move.deposit.messageKey === undefined) continue
    if (UNCLAIMED.has(move.phase)) w.put(key, encodeRecord(unboundMove(move)))
    if (move.phase === "claimed") w.put(key, encodeRecord({ ...move, rebind: true }))
  }
}
