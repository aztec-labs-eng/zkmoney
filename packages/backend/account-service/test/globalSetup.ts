/**
 * Vitest global setup — spins up a throwaway Docker Postgres for the store tests
 * and applies the account-service migrations. Forked from ens-gateway's setup.
 *
 * - Docker assigns a free loopback host port; ACCOUNT_SERVICE_TEST_DB_PORT can pin one for debugging
 * - tmpfs storage (ephemeral), container removed on teardown
 * - A missing Docker/Postgres is a HARD FAILURE, not a silent skip — the selected `test:pg` suite
 *   relies on this bring-up, and skipping would let concurrency-sensitive store tests pass green
 *   without ever running.
 */

import { execFileSync } from "node:child_process"
import { createServer, type AddressInfo } from "node:net"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"

const CONTAINER_NAME = `account-service-test-db-${process.pid}`
const REQUESTED_HOST_PORT = process.env.ACCOUNT_SERVICE_TEST_DB_PORT
const DB_USER = "postgres"
const DB_PASS = "postgres"
const DB_NAME = "account_service_test"
/**
 * TEST_DB_HOST_NETWORK=1 runs Postgres on the host's network at loopback: a container on Docker's bridge adds a network
 * interface, and every browser on the host drops its in-flight requests when one appears or goes (scripts/test-all.sh
 * runs this beside the E2E tests). Docker then publishes no port, so a free one is picked here.
 */
const HOST_NETWORK = process.env.TEST_DB_HOST_NETWORK === "1"
let databaseUrl: string | undefined

const __dirname = dirname(fileURLToPath(import.meta.url))

export async function setup() {
  try {
    const hostPort = requestedHostPort() ?? (HOST_NETWORK ? await freePort() : undefined)
    execFileSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        CONTAINER_NAME,
        "-e",
        `POSTGRES_USER=${DB_USER}`,
        "-e",
        `POSTGRES_PASSWORD=${DB_PASS}`,
        "-e",
        `POSTGRES_DB=${DB_NAME}`,
        ...(HOST_NETWORK
          ? ["--network", "host", "-e", `PGPORT=${hostPort}`]
          : ["-p", `127.0.0.1:${hostPort ?? ""}:5432`]),
        "--tmpfs",
        "/var/lib/postgresql/data",
        "postgres:16-alpine",
        ...(HOST_NETWORK ? ["postgres", "-c", "listen_addresses=127.0.0.1"] : []),
      ],
      { stdio: "pipe" },
    )
    const published = HOST_NETWORK
      ? `127.0.0.1:${hostPort}`
      : execFileSync("docker", ["port", CONTAINER_NAME, "5432/tcp"], { encoding: "utf8" }).trim()
    const assignedPort = Number(published.match(/:(\d+)$/)?.[1])
    if (!Number.isSafeInteger(assignedPort) || assignedPort <= 0) {
      throw new Error(`could not parse the published Postgres port from "${published}"`)
    }
    databaseUrl = `postgres://${DB_USER}:${DB_PASS}@127.0.0.1:${assignedPort}/${DB_NAME}`
    await waitForPostgres()
    await runMigrations()
    process.env.DATABASE_URL = databaseUrl
  } catch (err) {
    removeContainer()
    throw new Error(
      `[globalSetup] failed to bring up Postgres${
        REQUESTED_HOST_PORT ? ` on requested port ${REQUESTED_HOST_PORT}` : ""
      }: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

export async function teardown() {
  removeContainer()
}

function requestedHostPort(): number | undefined {
  if (!REQUESTED_HOST_PORT) return undefined
  const port = Number(REQUESTED_HOST_PORT)
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(
      `ACCOUNT_SERVICE_TEST_DB_PORT must be a valid TCP port, got "${REQUESTED_HOST_PORT}"`,
    )
  }
  return port
}

/** A loopback port free now, for a Postgres that Docker does not publish. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })
}

function removeContainer(): void {
  try {
    execFileSync("docker", ["rm", "-f", CONTAINER_NAME], { stdio: "pipe" })
  } catch {
    // best-effort — container may already be gone
  }
}

function getDatabaseUrl(): string {
  if (!databaseUrl) throw new Error("Postgres container has not published a port")
  return databaseUrl
}

async function runMigrations(): Promise<void> {
  const migrationsDir = resolve(__dirname, "../src/db/migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
  const pool = new pg.Pool({ connectionString: getDatabaseUrl() })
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
      const pool = new pg.Pool({
        connectionString: getDatabaseUrl(),
        connectionTimeoutMillis: 1_000,
      })
      await pool.query("SELECT 1")
      await pool.end()
      return
    } catch {
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  throw new Error(`Postgres did not become ready at ${getDatabaseUrl()} within ${maxWaitMs}ms`)
}
