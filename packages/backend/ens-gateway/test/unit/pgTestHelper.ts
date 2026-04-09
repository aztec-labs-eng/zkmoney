/**
 * Shared Postgres test helper.
 *
 * Provides a single pool and migration setup for all Pg store tests.
 * Call setupTestDb() in beforeAll and teardownTestDb() in afterAll.
 */

import * as fs from "node:fs"
import * as path from "node:path"
import pg from "pg"

const { Pool } = pg

let pool: pg.Pool | null = null

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new Pool({
      connectionString:
        process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/ens_gateway_test",
    })
  }
  return pool
}

export async function setupTestDb(): Promise<pg.Pool> {
  const p = getPool()

  // Drop existing tables
  await p.query(`
    DROP TABLE IF EXISTS app_attest_keys CASCADE;
    DROP TABLE IF EXISTS name_bindings CASCADE;
    DROP TABLE IF EXISTS l2_bindings CASCADE;
    DROP TABLE IF EXISTS users CASCADE;
  `)

  // Run migration
  const migrationPath = path.join(
    import.meta.dirname,
    "../../src/db/migrations/001_create_users_and_name_bindings.sql",
  )
  const migrationSql = fs.readFileSync(migrationPath, "utf-8")
  await p.query(migrationSql)

  return p
}

export async function truncateAll(): Promise<void> {
  const p = getPool()
  await p.query("TRUNCATE app_attest_keys, name_bindings, l2_bindings, users CASCADE")
}

export async function teardownTestDb(): Promise<void> {
  const p = getPool()
  await p.query(`
    DROP TABLE IF EXISTS app_attest_keys CASCADE;
    DROP TABLE IF EXISTS name_bindings CASCADE;
    DROP TABLE IF EXISTS l2_bindings CASCADE;
    DROP TABLE IF EXISTS users CASCADE;
  `)
  await p.end()
  pool = null
}
