/**
 * Storage migration: version 1 moves, from builds before the record took its current shape, are
 * dropped. Remove when no build that wrote `acct/moves` v1 remains.
 */
import type { Database, Write } from "../engine/database"
import { WalletError } from "../engine/errors"

export async function migrateMoves(
  from: number | undefined,
  w: Write,
  { db, prefix }: { db: Pick<Database, "range">; prefix: string },
): Promise<void> {
  if (from === undefined) return
  if (from !== 1) throw new WalletError("invariant", `moves: unknown version ${from}`)
  for (const [key] of await db.range(`${prefix}/`)) w.remove(key)
}
