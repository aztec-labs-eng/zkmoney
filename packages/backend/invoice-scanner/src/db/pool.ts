/**
 * Postgres pool for the invoice-scanner. Uses DATABASE_URL; falls back to localhost defaults for
 * local dev. Mirrors account-service/src/db/pool.ts, including the explicit acquisition timeout —
 * node-postgres waits forever by default, which turns a saturated pool into a hang instead of an
 * error every caller can decide on.
 */

import pg from "pg"

const { Pool } = pg

export const ACQUIRE_TIMEOUT_MS = 3_000
export const STATEMENT_TIMEOUT_MS = 5_000

const POOL_MAX = 10

export function createPool(): pg.Pool {
  const connectionString = process.env.DATABASE_URL
  const base = {
    max: POOL_MAX,
    connectionTimeoutMillis: ACQUIRE_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
  }
  if (connectionString) {
    // Plaintext-local hosts (localhost, loopback, dotless compose service names) get ssl off;
    // everything else encrypts without cert verification (private-subnet RDS, Amazon-CA cert).
    return new Pool({
      ...base,
      connectionString,
      ssl: /@(localhost|127\.0\.0\.1|postgres[^.:/]*)[:/]/.test(connectionString)
        ? false
        : { rejectUnauthorized: false },
    })
  }
  return new Pool({
    ...base,
    host: process.env.PGHOST ?? "localhost",
    port: parseInt(process.env.PGPORT ?? "5433", 10),
    database: process.env.PGDATABASE ?? "invoice_scanner",
    user: process.env.PGUSER ?? "postgres",
    password: process.env.PGPASSWORD ?? "postgres",
  })
}

export type { Pool } from "pg"
