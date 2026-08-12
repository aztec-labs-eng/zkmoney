import { mkdirSync } from "node:fs"
import net from "node:net"
import { dirname } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import pg from "pg"
import type { DbEnv } from "./env"

// Node's happy-eyeballs per-attempt timeout defaults to 250ms, shorter than
// the RTT from a far-away dev machine to the database region; every connect
// attempt (TLS and the Neon driver's WebSocket alike) gets aborted before the
// handshake answer arrives. Deployed runtimes sit next to the DB and never
// notice the longer allowance.
if (net.getDefaultAutoSelectFamilyAttemptTimeout() < 2000) {
  net.setDefaultAutoSelectFamilyAttemptTimeout(2000)
}

export type Db =
  | { kind: "postgres"; pool: pg.Pool }
  | { kind: "sqlite"; database: DatabaseSync }

/** Neon databases get the serverless driver (WebSocket transport, suited to
 * serverless runtimes); any other Postgres uses node-postgres. */
export function isNeonUrl(databaseUrl: string): boolean {
  try {
    return new URL(databaseUrl).hostname.endsWith(".neon.tech")
  } catch {
    return false
  }
}

// Drivers are imported lazily: the deployed function loads only the one the
// DATABASE_URL selects, and node:sqlite (dev/tests only) stays out entirely.
export async function createDb(env: DbEnv): Promise<Db> {
  if (env.databaseUrl) {
    if (isNeonUrl(env.databaseUrl)) {
      // pg-API-compatible fork; uses Node's global WebSocket (>= 22). The
      // cast is safe for everything we and better-auth's duck-typed adapter
      // touch: connect/query/end.
      const { Pool: NeonPool } = await import("@neondatabase/serverless")
      const pool = new NeonPool({ connectionString: env.databaseUrl })
      return { kind: "postgres", pool: pool as unknown as pg.Pool }
    }
    return { kind: "postgres", pool: new pg.Pool({ connectionString: env.databaseUrl }) }
  }
  const { DatabaseSync } = await import("node:sqlite")
  if (env.sqlitePath !== ":memory:") mkdirSync(dirname(env.sqlitePath), { recursive: true })
  return { kind: "sqlite", database: new DatabaseSync(env.sqlitePath) }
}

export async function closeDb(db: Db): Promise<void> {
  if (db.kind === "postgres") await db.pool.end()
  else db.database.close()
}
