/** Postgres pool for zkmoney-api (analytics events). Mirrors account-service/src/db/pool.ts. */

import pg from "pg"

const { Pool } = pg

export function createPool(): pg.Pool {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error("DATABASE_URL is required (see .env.example)")

  // Plaintext-local hosts (localhost, loopback, dotless compose service names) get ssl off;
  // everything else encrypts without cert verification (private-subnet RDS, Amazon-CA-signed cert).
  const pool = new Pool({
    connectionString,
    max: 10,
    // Fail fast during a Postgres outage instead of hanging requests — pg defaults to no timeouts.
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    ssl: /@(localhost|127\.0\.0\.1|postgres[^.:/]*)[:/]/.test(connectionString)
      ? false
      : { rejectUnauthorized: false },
  })
  // An idle client's connection fault surfaces as a pool 'error' event; unhandled it kills the process.
  pool.on("error", (err) => console.error("[pg] idle client error:", err))
  return pool
}

export type { Pool } from "pg"
