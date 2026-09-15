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
  | { kind: "postgres"; pool: pg.Pool; inTransaction?: boolean }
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

// Drivers are imported lazily: the deployed function loads only its configured Postgres driver,
// and node:sqlite (dev/tests only) stays out entirely.
export async function createDb(env: DbEnv): Promise<Db> {
  if (env.rdsProxy) {
    const { Signer } = await import("@aws-sdk/rds-signer")
    const signer = new Signer({
      hostname: env.rdsProxy.host,
      port: env.rdsProxy.port,
      region: env.rdsProxy.region,
      username: env.rdsProxy.username,
    })
    const pool = new pg.Pool({
      host: env.rdsProxy.host,
      port: env.rdsProxy.port,
      database: env.rdsProxy.database,
      user: env.rdsProxy.username,
      password: () => signer.getAuthToken(),
      ssl: { rejectUnauthorized: true },
      application_name: env.rdsProxy.applicationName,
      max: 2,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 60_000,
      maxLifetimeSeconds: 23 * 60 * 60,
    })
    // An idle client's network failure is otherwise an unhandled EventEmitter error.
    pool.on("error", (error) => console.error("[db] idle proxy client error", error))
    return { kind: "postgres", pool }
  }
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

// Single-source SQL helpers: statements are written once with `?` placeholders
// and rewritten to $n for Postgres, so both dialects run the same string.
function toPgSql(sql: string): string {
  let n = 0
  return sql.replace(/\?/g, () => `$${++n}`)
}

type SqlParam = string | number | null

export function placeholders(values: unknown[]): string {
  return values.map(() => "?").join(", ")
}

/** Runs a statement; returns the number of affected rows. */
export async function dbRun(db: Db, sql: string, params: SqlParam[] = []): Promise<number> {
  if (db.kind === "sqlite") {
    return Number(db.database.prepare(sql).run(...params).changes)
  }
  const res = await db.pool.query(toPgSql(sql), params)
  return res.rowCount ?? 0
}

/** Runs a query; returns all rows. Alias result columns with double quotes to keep casing. */
export async function dbAll<T>(db: Db, sql: string, params: SqlParam[] = []): Promise<T[]> {
  if (db.kind === "sqlite") {
    return db.database.prepare(sql).all(...params) as T[]
  }
  const res = await db.pool.query(toPgSql(sql), params)
  return res.rows as T[]
}

export async function dbGet<T>(db: Db, sql: string, params: SqlParam[] = []): Promise<T | null> {
  const rows = await dbAll<T>(db, sql, params)
  return rows[0] ?? null
}

/**
 * Runs `fn` atomically: every statement issued through the passed handle commits or rolls back as
 * one. Postgres pins a dedicated connection (a pool's statements would interleave with other
 * requests); the PoolClient cast is safe because the helpers above only call `pool.query`.
 * SQLite uses a savepoint, which works standalone and nests inside any transaction an adapter
 * (better-auth) may already hold on the shared connection. Nested calls on a Postgres handle
 * that is already a transaction (`inTransaction`) use a savepoint too — its `pool` is really the
 * pinned PoolClient, so grabbing a second connection would escape the outer transaction.
 */
export async function dbTransaction<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  if (db.kind === "sqlite") {
    db.database.exec("savepoint db_transaction")
    try {
      const result = await fn(db)
      db.database.exec("release db_transaction")
      return result
    } catch (error) {
      db.database.exec("rollback to db_transaction; release db_transaction")
      throw error
    }
  }
  if (db.inTransaction) {
    await db.pool.query("savepoint db_transaction")
    try {
      const result = await fn(db)
      await db.pool.query("release savepoint db_transaction")
      return result
    } catch (error) {
      await db.pool.query("rollback to savepoint db_transaction").catch(() => {})
      throw error
    }
  }
  const client = await db.pool.connect()
  const tx: Db = { kind: "postgres", pool: client as unknown as pg.Pool, inTransaction: true }
  try {
    await client.query("begin")
    const result = await fn(tx)
    await client.query("commit")
    return result
  } catch (error) {
    await client.query("rollback").catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
