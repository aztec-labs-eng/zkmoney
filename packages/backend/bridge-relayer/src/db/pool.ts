/**
 * Database connection pool for the bridge relayer.
 *
 * Uses DATABASE_URL env var (standard Postgres connection string).
 * Falls back to individual PG* env vars for local development.
 */

import pg from "pg"

const { Pool } = pg

export function createPool(): pg.Pool {
  const connectionString = process.env.DATABASE_URL

  if (connectionString) {
    // RDS cert is Amazon-CA-signed (rejected by Node's default trust store);
    // private subnet, so encrypt without verifying. Plaintext-local hosts —
    // localhost, loopback, and dotless compose service names (postgres,
    // postgres-bridge on the dev host) — get ssl off; compose postgres
    // doesn't speak SSL at all.
    return new Pool({
      connectionString,
      max: 10,
      ssl: /@(localhost|127\.0\.0\.1|postgres[^.:/]*)[:/]/.test(connectionString)
        ? false
        : { rejectUnauthorized: false },
    })
  }

  return new Pool({
    host: process.env.PGHOST ?? "localhost",
    port: parseInt(process.env.PGPORT ?? "5432", 10),
    database: process.env.PGDATABASE ?? "bridge_relayer",
    user: process.env.PGUSER ?? "postgres",
    password: process.env.PGPASSWORD ?? "postgres",
    max: 10,
  })
}

export type { Pool } from "pg"
