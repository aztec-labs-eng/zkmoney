/** Postgres pool for zkmoney-api (analytics events). Mirrors account-service/src/db/pool.ts. */

import pg from "pg"

const { Pool } = pg

export function createPool(): pg.Pool {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error("DATABASE_URL is required (see .env.example)")

  // Plaintext-local hosts (localhost, loopback, dotless compose service names) get ssl off;
  // everything else encrypts without cert verification (private-subnet RDS, Amazon-CA-signed cert).
  return new Pool({
    connectionString,
    max: 10,
    ssl: /@(localhost|127\.0\.0\.1|postgres[^.:/]*)[:/]/.test(connectionString)
      ? false
      : { rejectUnauthorized: false },
  })
}

export type { Pool } from "pg"
