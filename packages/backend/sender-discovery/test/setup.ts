/**
 * Test setup utilities for sender-discovery.
 *
 * Requires a running Postgres on port 5434 (docker compose up -d).
 * Creates tables if they don't exist, truncates between tests.
 */

import pg from "pg"
import { pool as appPool, closeDatabase as closeAppPool } from "../src/db/index.js"

const { Pool } = pg

const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5434/sender_discovery"

/**
 * No-op — migrations run once in `globalSetup.ts` before any test file's
 * `beforeAll` fires. Kept for API compatibility so individual test files
 * can still call `setupTestDatabase()` without branching. Running
 * migrations here under parallel test files would race and trigger
 * `duplicate key value violates unique constraint pg_class_*` errors.
 */
export async function setupTestDatabase(): Promise<void> {
  // Intentionally blank. See comment above.
}

export async function truncateAll() {
  // Order matters: transfer_events_v2 FKs device_keys_v2. CASCADE takes care
  // of it either way but listing in dependency order is clearer.
  await appPool.query(
    "TRUNCATE transfer_events_v2, device_keys_v2, transfer_events, device_keys RESTART IDENTITY CASCADE",
  )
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
