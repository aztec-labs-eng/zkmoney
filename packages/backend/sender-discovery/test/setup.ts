/**
 * Test setup utilities for sender-discovery.
 *
 * Requires a running Postgres on port 5434 (docker compose up -d).
 * Creates tables if they don't exist, truncates between tests.
 */

import pg from "pg"
import { readFileSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { pool as appPool, closeDatabase as closeAppPool } from "../src/db/index.js"

const { Pool } = pg

const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5434/sender_discovery"

/**
 * Run migrations using the app's own pool (same pool the routes use).
 * This avoids dual-pool issues — there's only one connection pool.
 */
export async function setupTestDatabase() {
  const __dirname = dirname(fileURLToPath(import.meta.url))
  const migrationSql = readFileSync(
    resolve(__dirname, "../src/db/migrations/001_create.sql"),
    "utf-8",
  )

  try {
    await appPool.query(migrationSql)
  } catch (err: any) {
    if (!err.message?.includes("already exists")) {
      throw err
    }
  }
}

export async function truncateAll() {
  await appPool.query("TRUNCATE transfer_events, device_keys RESTART IDENTITY CASCADE")
}

export async function teardownTestDatabase() {
  await closeAppPool()
}

export async function isDatabaseAvailable(): Promise<boolean> {
  try {
    const pool = new Pool({ connectionString: TEST_DATABASE_URL, connectionTimeoutMillis: 3000 })
    const client = await pool.connect()
    client.release()
    await pool.end()
    return true
  } catch {
    return false
  }
}
