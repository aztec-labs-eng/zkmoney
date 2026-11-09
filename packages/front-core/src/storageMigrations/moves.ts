/**
 * Storage migration: the Savings moves older builds kept under `acct/savingsMoves` and in their
 * `RecordStorage` blob, dropped when the moves store first opens. Replay rebuilds them from the
 * chain. Remove when no supported build older than the one that writes `acct/moves` v1 remains.
 */
import type { Database, Write } from "../engine/database"

const SAVINGS_MOVES = "acct/savingsMoves"
const SAVINGS_MOVES_META = "acct/meta/savingsMoves"
const SAVINGS_MOVES_BLOB = "@obsidion/savings/moves"

/** Stages the removal of every key the Savings moves were saved under. */
export async function dropSavingsMoves(db: Pick<Database, "range">, w: Write): Promise<void> {
  for (const prefix of [`${SAVINGS_MOVES}/`, `${SAVINGS_MOVES}.i/`])
    for (const [key] of await db.range(prefix)) w.remove(key)
  for (const key of [SAVINGS_MOVES_META, `${SAVINGS_MOVES_META}.build`, SAVINGS_MOVES_BLOB])
    w.remove(key)
}
