/**
 * Postgres pool for the account-service (App-Attest counters + claim ledgers).
 * Uses DATABASE_URL; falls back to localhost defaults for local dev. Mirrors
 * ens-gateway/src/db/pool.ts.
 */

import pg from "pg"

const { Pool } = pg

export function createPool(): pg.Pool {
  const connectionString = process.env.DATABASE_URL

  if (connectionString) {
    // Plaintext-local hosts (localhost, loopback, dotless compose service
    // names) get ssl off; everything else encrypts without cert verification
    // (private-subnet RDS, Amazon-CA-signed cert).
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
    database: process.env.PGDATABASE ?? "account_service",
    user: process.env.PGUSER ?? "postgres",
    password: process.env.PGPASSWORD ?? "postgres",
    max: 10,
  })
}

export type { Pool } from "pg"
