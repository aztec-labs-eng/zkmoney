/**
 * Throwaway Docker Postgres for the store and route suites, with every migration applied twice —
 * they are re-applied on every boot, so a second pass must be a no-op. A missing Docker is a hard
 * failure, not a skip: the concurrency-sensitive cases would otherwise pass green without running.
 */

import { execSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"

import { applyMigrations as applyStoreMigrations } from "../src/store/migrate.js"

const CONTAINER_NAME = "invoice-scanner-test-db"
const HOST_PORT = Number(process.env.INVOICE_SCANNER_TEST_DB_PORT ?? 5437)
const DATABASE_URL = `postgres://postgres:postgres@localhost:${HOST_PORT}/invoice_scanner_test`

const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), "../src/db/migrations")

export async function setup() {
  try {
    execSync(`docker rm -f ${CONTAINER_NAME} 2>/dev/null || true`, { stdio: "pipe" })
    execSync(
      [
        "docker run -d",
        `--name ${CONTAINER_NAME}`,
        "-e POSTGRES_USER=postgres",
        "-e POSTGRES_PASSWORD=postgres",
        "-e POSTGRES_DB=invoice_scanner_test",
        `-p ${HOST_PORT}:5432`,
        "--tmpfs /var/lib/postgresql/data",
        "postgres:16-alpine",
      ].join(" "),
      { stdio: "pipe" },
    )
    await waitForPostgres()
    const pool = new pg.Pool({ connectionString: DATABASE_URL })
    try {
      await applyMigrations(pool)
      await applyMigrations(pool)
    } finally {
      await pool.end()
    }
    process.env.DATABASE_URL = DATABASE_URL
  } catch (err) {
    throw new Error(
      `[globalSetup] failed to bring up Postgres on port ${HOST_PORT}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
  }
}

export async function teardown() {
  try {
    execSync(`docker stop ${CONTAINER_NAME} && docker rm ${CONTAINER_NAME}`, { stdio: "pipe" })
  } catch {
    // best-effort — the container may already be gone
  }
}

/** Same order as the service's migration CLI: the auth tables, then the invoice tables. */
async function applyMigrations(pool: pg.Pool): Promise<void> {
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
  for (const file of files) {
    await pool.query(readFileSync(resolve(migrationsDir, file), "utf-8"))
  }
  await applyStoreMigrations(pool, () => {})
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
