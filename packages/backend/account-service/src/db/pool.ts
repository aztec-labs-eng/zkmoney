/**
 * Postgres pools for the account-service. Uses DATABASE_URL; falls back to
 * localhost defaults for local dev. Mirrors ens-gateway/src/db/pool.ts.
 *
 * Every pool sets an explicit acquisition timeout. node-postgres defaults it to
 * 0 — wait forever — so a saturated pool produces a hang rather than an error,
 * and every catch-based failure posture in the service stops working: the quota
 * ledger cannot return its fail-closed 503, and the limiters cannot fail open.
 * A bounded wait is what turns saturation into a decision instead of a stall.
 */

import pg from "pg"

const { Pool } = pg

/**
 * Long enough to ride out a brief burst, short enough that callers still get an answer. Exported
 * because a caller that deadlines its own wait must sit above both, or it gives up before the thing
 * blocking it is allowed to fail.
 */
export const ACQUIRE_TIMEOUT_MS = 3_000
export const STATEMENT_TIMEOUT_MS = 5_000

/**
 * Limiter writes land on their own pool. They run on nearly every request, far more often than
 * the ledgers, and a shared pool would let that volume queue ahead of quota-ledger work — letting
 * cheap traffic starve the control that protects money.
 */
const LIMITER_POOL_MAX = 5
const LEDGER_POOL_MAX = 10

export function databaseSchema(): string | undefined {
  const schema = process.env.ACCOUNT_DATABASE_SCHEMA
  if (schema !== undefined && !/^account_[a-z0-9_]{1,55}$/.test(schema)) {
    throw new Error("ACCOUNT_DATABASE_SCHEMA must be a generation schema with the account_ prefix")
  }
  return schema
}

function poolConfig(max: number): pg.PoolConfig {
  const connectionString = process.env.DATABASE_URL
  const schema = databaseSchema()
  if (schema && connectionString && new URL(connectionString).searchParams.has("options")) {
    throw new Error("DATABASE_URL options are not permitted with ACCOUNT_DATABASE_SCHEMA")
  }
  const base = {
    max,
    ...(schema ? { options: `-c search_path=${schema}` } : {}),
    connectionTimeoutMillis: ACQUIRE_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
  }
  if (connectionString) {
    // Plaintext-local hosts (localhost, loopback, dotless compose service
    // names) get ssl off; everything else encrypts without cert verification
    // (private-subnet RDS, Amazon-CA-signed cert).
    return {
      ...base,
      connectionString,
      ssl: /@(localhost|127\.0\.0\.1|postgres[^.:/]*)[:/]/.test(connectionString)
        ? false
        : { rejectUnauthorized: false },
    }
  }
  return {
    ...base,
    host: process.env.PGHOST ?? "localhost",
    port: parseInt(process.env.PGPORT ?? "5432", 10),
    database: process.env.PGDATABASE ?? "account_service",
    user: process.env.PGUSER ?? "postgres",
    password: process.env.PGPASSWORD ?? "postgres",
  }
}

/** The ledger pool: the claim ledger and the name-policy tables. */
export function createPool(): pg.Pool {
  return new Pool(poolConfig(LEDGER_POOL_MAX))
}

/** The limiter pool, isolated from the ledgers so its volume cannot queue ahead of them. */
export function createLimiterPool(): pg.Pool {
  return new Pool(poolConfig(LIMITER_POOL_MAX))
}

export type { Pool } from "pg"
