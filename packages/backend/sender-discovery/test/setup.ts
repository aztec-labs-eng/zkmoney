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
  const migrationsDir = resolve(__dirname, "../src/db/migrations")

  const migrations = ["001_create.sql", "002_privacy.sql", "003_drop_transfers.sql"]
  for (const file of migrations) {
    const sql = readFileSync(resolve(migrationsDir, file), "utf-8")
    try {
      await appPool.query(sql)
    } catch (err: any) {
      // Skip if migration was already applied (table/column/index already exists or was already renamed)
      if (err.message?.includes("already exists") || err.message?.includes("does not exist")) {
        continue
      }
      throw err
    }
  }
}

export async function truncateAll() {
  // `transfer_events` was dropped in 003_drop_transfers.sql when the XMTP
  // DM flow replaced the announcement path. Only `device_keys` remains.
  await appPool.query("TRUNCATE device_keys RESTART IDENTITY CASCADE")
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
