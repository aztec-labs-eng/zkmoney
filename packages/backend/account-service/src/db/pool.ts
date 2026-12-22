import pg from "pg"

const { Pool } = pg

export const ACQUIRE_TIMEOUT_MS = 3_000
export const STATEMENT_TIMEOUT_MS = 5_000

const LIMITER_POOL_MAX = 5
const LEDGER_POOL_MAX = 10

function poolConfig(max: number, connectionString = process.env.DATABASE_URL): pg.PoolConfig {
  const base = {
    max,
    connectionTimeoutMillis: ACQUIRE_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
  }
  if (connectionString) {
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

export function createPool(connectionString?: string): pg.Pool {
  return new Pool(poolConfig(LEDGER_POOL_MAX, connectionString))
}

export function createLimiterPool(): pg.Pool {
  return new Pool(poolConfig(LIMITER_POOL_MAX))
}

export type { Pool } from "pg"
