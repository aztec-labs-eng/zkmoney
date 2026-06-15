/**
 * Shared Postgres test helper.
 *
 * Provides a single pool and migration setup for all Pg store tests.
 * Call setupTestDb() in beforeAll and teardownTestDb() in afterAll.
 */

import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const { Pool } = pg

let pool: pg.Pool | null = null

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new Pool({
      connectionString:
        process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/ens_gateway_test",
    })
  }
  return pool
}

export async function setupTestDb(): Promise<pg.Pool> {
  const p = getPool()

  // Drop existing tables
  await p.query(`
    DROP TABLE IF EXISTS stealth_addresses CASCADE;
    DROP TABLE IF EXISTS app_attest_keys CASCADE;
    DROP TABLE IF EXISTS name_bindings CASCADE;
    DROP TABLE IF EXISTS l2_bindings CASCADE;
    DROP TABLE IF EXISTS users CASCADE;
    DROP TABLE IF EXISTS event_cursor CASCADE;
  `)

  // Run migrations in order
  const migrationsDir = path.join(__dirname, "../../src/db/migrations")
  const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()
  for (const file of migrationFiles) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf-8")
    await p.query(sql)
  }

  return p
}

export async function truncateAll(): Promise<void> {
  const p = getPool()
  await p.query(
    "TRUNCATE stealth_addresses, app_attest_keys, name_bindings, l2_bindings, users, event_cursor CASCADE",
  )
}

export async function teardownTestDb(): Promise<void> {
  const p = getPool()
  await p.query(`
    DROP TABLE IF EXISTS stealth_addresses CASCADE;
    DROP TABLE IF EXISTS app_attest_keys CASCADE;
    DROP TABLE IF EXISTS name_bindings CASCADE;
    DROP TABLE IF EXISTS l2_bindings CASCADE;
    DROP TABLE IF EXISTS users CASCADE;
    DROP TABLE IF EXISTS event_cursor CASCADE;
  `)
  await p.end()
  pool = null
}
