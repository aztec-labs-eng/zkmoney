/**
 * Test setup utilities for xmtp-registry.
 *
 * Assumes a Postgres instance is running on the port set in DATABASE_URL
 * (globalSetup.ts boots one via Docker on 5440). Applies migrations
 * idempotently and provides a `truncateAll` helper for per-test isolation.
 */

import pg from "pg"
import { readFileSync, readdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { pool as appPool, closeDatabase as closeAppPool } from "../src/db/index.js"

const { Pool } = pg

const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5440/xmtp_registry_test"

export async function setupTestDatabase() {
  const __dirname = dirname(fileURLToPath(import.meta.url))
  const migrationsDir = resolve(__dirname, "../src/db/migrations")

  const migrations = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()

  for (const file of migrations) {
    const sql = readFileSync(resolve(migrationsDir, file), "utf-8")
    try {
      await appPool.query(sql)
    } catch (err: any) {
      if (err.message?.includes("already exists") || err.message?.includes("does not exist")) {
        continue
      }
      throw err
    }
  }
}

export async function truncateAll() {
  await appPool.query("TRUNCATE xmtp_identifiers RESTART IDENTITY CASCADE")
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
