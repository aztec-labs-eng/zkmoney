/**
 * Vitest global setup — spins up a Docker Postgres container for tests.
 *
 * - Port 5436 (distinct from dev DB on 5434 and other packages' test DBs)
 * - tmpfs storage (ephemeral, no cleanup needed)
 * - Container is removed on teardown (and stale ones are cleaned up on startup)
 */

import { execSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"

const CONTAINER_NAME = "sender-discovery-test-db"
const HOST_PORT = 5436
const DB_USER = "postgres"
const DB_PASS = "postgres"
const DB_NAME = "sender_discovery_test"
const DATABASE_URL = `postgres://${DB_USER}:${DB_PASS}@localhost:${HOST_PORT}/${DB_NAME}`

export async function setup() {
  try {
    execSync(`docker rm -f ${CONTAINER_NAME} 2>/dev/null || true`, { stdio: "pipe" })

    execSync(
      [
        "docker run -d",
        `--name ${CONTAINER_NAME}`,
        `-e POSTGRES_USER=${DB_USER}`,
        `-e POSTGRES_PASSWORD=${DB_PASS}`,
        `-e POSTGRES_DB=${DB_NAME}`,
        `-p ${HOST_PORT}:5432`,
        "--tmpfs /var/lib/postgresql/data",
        "postgres:16-alpine",
      ].join(" "),
      { stdio: "pipe" },
    )

    await waitForPostgres()

    process.env.DATABASE_URL = DATABASE_URL

    // Apply migrations ONCE here, before any test file's beforeAll fires.
    // This avoids parallel test files racing on CREATE TABLE and hitting
    // "duplicate key value violates unique constraint pg_class_relname_nsp_index"
    // — which pg's DDL emits when two sessions attempt to create the same
    // table simultaneously. The "skip on already-exists" pattern in
    // setup.ts's runtime migrator doesn't match this specific error.
    await applyMigrations()
  } catch {
    console.warn(
      "[globalSetup] Docker not available — skipping Postgres setup. Tests requiring DB will fail.",
    )
  }
}

export async function teardown() {
  try {
    execSync(`docker stop ${CONTAINER_NAME} && docker rm ${CONTAINER_NAME}`, { stdio: "pipe" })
  } catch {
    // Best-effort — container may already be gone
  }
}

async function waitForPostgres(maxWaitMs = 30_000): Promise<void> {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    try {
      const pool = new pg.Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1_000 })
      await pool.query("SELECT 1")
      await pool.end()
      return
    } catch {
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  throw new Error(`Postgres did not become ready on port ${HOST_PORT} within ${maxWaitMs}ms`)
}

async function applyMigrations(): Promise<void> {
  const __dirname = dirname(fileURLToPath(import.meta.url))
  const migrationsDir = resolve(__dirname, "../src/db/migrations")
  const migrations = ["001_create.sql", "002_privacy.sql", "003_app_attest_only.sql"]

  const pool = new pg.Pool({ connectionString: DATABASE_URL })
  try {
    for (const file of migrations) {
      const sql = readFileSync(resolve(migrationsDir, file), "utf-8")
      try {
        await pool.query(sql)
      } catch (err: any) {
        // Idempotent retry — already-applied migrations are fine.
        if (
          err.message?.includes("already exists") ||
          err.message?.includes("does not exist")
        ) {
          continue
        }
        throw err
      }
    }
  } finally {
    await pool.end()
  }
}
