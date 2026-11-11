/**
 * Vitest global setup for the Postgres view tests: readies the disposable server TEST_DATABASE_URL names, which the
 * suite's runner provides (scripts/run_test.sh packages/backend/zkmoney-api test:pg, a CI3 compose project; or, for
 * test:provisioner, a server in the suite's own isolated container). The suite starts no database itself.
 *
 * - The server's TCP logins are SCRAM, so a wrong password is refused
 * - Creates zkmoney_reporting BEFORE migrating, so the grant DO-blocks take the granting branch
 * - Applies every migration TWICE: replay safety is part of the contract under test
 * - A missing server is a HARD FAILURE, not a silent skip
 * - Exports the database as ZKMONEY_API_TEST_DATABASE_URL, which test guards compare DATABASE_URL to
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
        "scripts/run_test.sh packages/backend/zkmoney-api test:pg, which serves its database",
    )
  }
  try {
    await waitForPostgres(databaseUrl)
    const pool = new pg.Pool({ connectionString: databaseUrl })
    try {
      await pool.query("CREATE ROLE zkmoney_reporting")
      await runMigrations(pool)
      await runMigrations(pool)
    } finally {
      await pool.end()
    }
    process.env.DATABASE_URL = databaseUrl
    process.env.ZKMONEY_API_TEST_DATABASE_URL = databaseUrl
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

async function runMigrations(pool: pg.Pool): Promise<void> {
  const migrationsDir = resolve(__dirname, "../../src/db/migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
  for (const file of files) {
    await pool.query(readFileSync(resolve(migrationsDir, file), "utf-8"))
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
