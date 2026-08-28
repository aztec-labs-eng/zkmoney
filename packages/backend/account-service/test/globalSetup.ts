/**
 * Vitest global setup — spins up a throwaway Docker Postgres for the store tests
 * and applies the account-service migrations. Forked from ens-gateway's setup.
 *
 * - Port 5434 (avoids the dev DB on 5432 and ens-gateway's test DB on 5433); override with
 *   ACCOUNT_SERVICE_TEST_DB_PORT on a box whose sandbox stack holds 5434 (zkmoney-api's compose)
 * - tmpfs storage (ephemeral), container removed on teardown
 * - A missing Docker/Postgres is a HARD FAILURE, not a silent skip — the CI job
 *   (ci-postgres.yml) relies on this bring-up, and skipping would let the
 *   concurrency-sensitive store tests pass green without ever running.
 */

import { execSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"

const CONTAINER_NAME = "account-service-test-db"
const HOST_PORT = Number(process.env.ACCOUNT_SERVICE_TEST_DB_PORT ?? 5434)
const DB_USER = "postgres"
const DB_PASS = "postgres"
const DB_NAME = "account_service_test"
const DATABASE_URL = `postgres://${DB_USER}:${DB_PASS}@localhost:${HOST_PORT}/${DB_NAME}`

const __dirname = dirname(fileURLToPath(import.meta.url))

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
    await runMigrations()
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
    // best-effort — container may already be gone
  }
}

async function runMigrations(): Promise<void> {
  const migrationsDir = resolve(__dirname, "../src/db/migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
  const pool = new pg.Pool({ connectionString: DATABASE_URL })
  try {
    for (const file of files) {
      await pool.query(readFileSync(resolve(migrationsDir, file), "utf-8"))
    }
  } finally {
    await pool.end()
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
