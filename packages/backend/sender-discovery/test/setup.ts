/**
 * Test setup utilities for sender-discovery.
 *
 * Requires a running Postgres on port 5434 (docker compose up -d).
 * Creates tables if they don't exist, truncates between tests.
 */

import pg from "pg"
import { drizzle } from "drizzle-orm/node-postgres"
import { sql } from "drizzle-orm"
import { readFileSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import * as schema from "../src/db/schema.js"

const { Pool } = pg

const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5434/sender_discovery"

let testPool: pg.Pool | null = null
let testDb: ReturnType<typeof drizzle<typeof schema>> | null = null

export async function setupTestDatabase() {
  if (!testPool) {
    testPool = new Pool({ connectionString: TEST_DATABASE_URL, max: 5 })
    testDb = drizzle(testPool, { schema })
  }

  // Run migration to ensure tables exist
  const __dirname = dirname(fileURLToPath(import.meta.url))
  const migrationSql = readFileSync(
    resolve(__dirname, "../src/db/migrations/001_create.sql"),
    "utf-8",
  )

  try {
    await testPool.query(migrationSql)
  } catch (err: any) {
    // Tables already exist — that's fine
    if (!err.message?.includes("already exists")) {
      throw err
    }
  }

  return { db: testDb!, pool: testPool }
}

export async function truncateAll() {
  if (!testPool) throw new Error("Test database not initialized")
  await testPool.query("TRUNCATE transfer_events, device_keys RESTART IDENTITY CASCADE")
}

export async function teardownTestDatabase() {
  if (testPool) {
    await testPool.end()
    testPool = null
    testDb = null
  }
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
