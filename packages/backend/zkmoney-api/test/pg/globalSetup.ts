/**
 * Vitest global setup for the Postgres view tests — throwaway Docker Postgres, mirroring
 * account-service/test/globalSetup.ts.
 *
 * - Port 5436 (dev DB 5432, ens-gateway 5433, account-service 5434); ZKMONEY_API_TEST_DB_PORT and
 *   ZKMONEY_API_TEST_DB_CONTAINER override the port and container name for parallel local runs
 * - Creates zkmoney_reporting BEFORE migrating, so the grant DO-blocks take the granting branch
 * - Applies every migration TWICE — replay safety is part of the contract under test
 * - A missing Docker is a HARD FAILURE, not a silent skip (ci-postgres.yml relies on this)
 * - Exports the database as ZKMONEY_API_TEST_DATABASE_URL, which test guards compare DATABASE_URL to
 */

import { execSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"

const CONTAINER_NAME = process.env.ZKMONEY_API_TEST_DB_CONTAINER ?? "zkmoney-api-test-db"
const HOST_PORT = Number(process.env.ZKMONEY_API_TEST_DB_PORT ?? 5436)
const DB_USER = "postgres"
const DB_PASS = "postgres"
const DB_NAME = "zkmoney_api_test"
const DATABASE_URL = `postgres://${DB_USER}:${DB_PASS}@127.0.0.1:${HOST_PORT}/${DB_NAME}`

const __dirname = dirname(fileURLToPath(import.meta.url))

export async function setup() {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(CONTAINER_NAME)) {
    throw new Error(`ZKMONEY_API_TEST_DB_CONTAINER is not a Docker name: "${CONTAINER_NAME}"`)
  }
  if (!Number.isInteger(HOST_PORT) || HOST_PORT < 1 || HOST_PORT > 65535) {
    throw new Error(`ZKMONEY_API_TEST_DB_PORT must be a TCP port, got "${HOST_PORT}"`)
  }
  try {
    execSync(`docker rm -f ${CONTAINER_NAME} 2>/dev/null || true`, { stdio: "pipe" })
    execSync(
      [
        "docker run -d",
        `--name ${CONTAINER_NAME}`,
        `-e POSTGRES_USER=${DB_USER}`,
        `-e POSTGRES_PASSWORD=${DB_PASS}`,
        `-e POSTGRES_DB=${DB_NAME}`,
        `-p 127.0.0.1:${HOST_PORT}:5432`,
        "--tmpfs /var/lib/postgresql/data",
        "postgres:16-alpine",
      ].join(" "),
      { stdio: "pipe" },
    )
    await waitForPostgres()
    const pool = new pg.Pool({ connectionString: DATABASE_URL })
    try {
      await pool.query("CREATE ROLE zkmoney_reporting")
      await runMigrations(pool)
      await runMigrations(pool)
    } finally {
      await pool.end()
    }
    process.env.DATABASE_URL = DATABASE_URL
    process.env.ZKMONEY_API_TEST_DATABASE_URL = DATABASE_URL
    process.env.ZKMONEY_API_TEST_DB_CONTAINER = CONTAINER_NAME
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

async function runMigrations(pool: pg.Pool): Promise<void> {
  const migrationsDir = resolve(__dirname, "../../src/db/migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
  for (const file of files) {
    await pool.query(readFileSync(resolve(migrationsDir, file), "utf-8"))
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
