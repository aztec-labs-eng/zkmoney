/**
 * Vitest global setup: readies the disposable Postgres TEST_DATABASE_URL names for the store tests and applies the
 * account-service migrations. The suite's runner provides the server (scripts/run_test.sh
 * packages/backend/account-service test:pg, a CI3 compose project); the suite starts no database itself.
 *
 * - A missing server is a HARD FAILURE, not a silent skip: the selected `test:pg` suite relies on it, and skipping
 *   would let concurrency-sensitive store tests pass green without ever running.
 */

import { readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"

const __dirname = dirname(fileURLToPath(import.meta.url))

export async function setup() {
  const databaseUrl = process.env.TEST_DATABASE_URL
  if (!databaseUrl) {
    throw new Error(
      "[globalSetup] TEST_DATABASE_URL is unset: run the suite through " +
        "scripts/run_test.sh packages/backend/account-service test:pg, which serves its database",
    )
  }
  try {
    await waitForPostgres(databaseUrl)
    await runMigrations(databaseUrl)
    process.env.DATABASE_URL = databaseUrl
  } catch (err) {
    throw new Error(
      `[globalSetup] failed to ready Postgres at ${redacted(databaseUrl)}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
  }
}

/** The URL without its password, for an error message. */
function redacted(url: string): string {
  const parsed = new URL(url)
  if (parsed.password) parsed.password = "***"
  return parsed.toString()
}

async function runMigrations(databaseUrl: string): Promise<void> {
  const migrationsDir = resolve(__dirname, "../src/db/migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
  const pool = new pg.Pool({ connectionString: databaseUrl })
  try {
    for (const file of files) {
      await pool.query(readFileSync(resolve(migrationsDir, file), "utf-8"))
    }
  } finally {
    await pool.end()
  }
}

async function waitForPostgres(databaseUrl: string, maxWaitMs = 30_000): Promise<void> {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    try {
      const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1_000 })
      await pool.query("SELECT 1")
      await pool.end()
      return
    } catch {
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  throw new Error(`Postgres did not become ready within ${maxWaitMs}ms`)
}
