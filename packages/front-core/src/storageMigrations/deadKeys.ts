/**
 * Storage migration: the keys older builds kept in a namespace for stores this build deleted (the
 * zkJWT state, proof cache and sealed proofs, the issued connects and the pending connect-backs),
 * removed when the namespace's paylinks store opens at version 2. Remove when no supported build
 * older than the one that writes `acct/paylinks` v2 remains.
 */
import type { Database, Write } from "../engine/store/database"

const DEAD_KEYS = [
  "@obsidion/zkjwt/state",
  "@obsidion/zkjwt/proof-cache",
  "obsidion_issued_connects",
  "obsidion_pending_connect_backs",
  "acct/meta/zkJwtProofs",
  "acct/meta/zkJwtProofs.build",
]

/** The sealed zkJWT proofs' records and index entries. */
const DEAD_PREFIXES = ["acct/zkJwtProofs/", "acct/zkJwtProofs.i/"]

/** Stages the removal of every dead key in `db`; one already gone changes nothing. */
export async function removeDeadKeys(db: Database, w: Write): Promise<void> {
  for (const key of DEAD_KEYS) w.remove(key)
  for (const prefix of DEAD_PREFIXES) for (const [key] of await db.range(prefix)) w.remove(key)
}
