import { drizzle } from "drizzle-orm/node-postgres"
import pg from "pg"
import * as schema from "./schema.js"

const { Pool } = pg

// Lazy Pool — constructed on first access, not at module load. That lets
// app.ts call loadSecretsIntoEnv() before any query path touches the DB
// (without it, eager construction would bake the localhost fallback in
// before AWS-resolved DATABASE_URL lands in process.env).

let _pool: pg.Pool | null = null
let _db: ReturnType<typeof drizzle<typeof schema>> | null = null

function ensureInit(): ReturnType<typeof drizzle<typeof schema>> {
  if (_db) return _db
  const connectionString =
    process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5433/email_registry"
  // RDS presents an Amazon-CA cert that Node's default trust store rejects
  // (SELF_SIGNED_CERT_IN_CHAIN). The DB is in a private subnet, so encrypt
  // without verifying; plaintext-local hosts (localhost, loopback, dotless
  // compose service names like postgres) get ssl off.
  _pool = new Pool({
    connectionString,
    max: 10,
    ssl: /@(localhost|127\.0\.0\.1|postgres[^.:/]*)[:/]/.test(connectionString)
      ? false
      : { rejectUnauthorized: false },
  })
  _db = drizzle(_pool, { schema })
  return _db
}

// Proxy preserves the existing `import { db } from "./db/index.js"` shape
// across all call sites — drizzle's query builder methods (insert/select/
// update/delete) are forwarded to the real instance after first access.
export const db = new Proxy({} as ReturnType<typeof drizzle<typeof schema>>, {
  get(_t, prop) {
    const real = ensureInit() as unknown as Record<string | symbol, unknown>
    const value = real[prop]
    return typeof value === "function" ? (value as Function).bind(real) : value
  },
})

export const pool = new Proxy({} as pg.Pool, {
  get(_t, prop) {
    ensureInit()
    const real = _pool as unknown as Record<string | symbol, unknown>
    const value = real[prop]
    return typeof value === "function" ? (value as Function).bind(real) : value
  },
})

export async function closeDatabase() {
  if (_pool) {
    await _pool.end()
    _pool = null
    _db = null
  }
}
