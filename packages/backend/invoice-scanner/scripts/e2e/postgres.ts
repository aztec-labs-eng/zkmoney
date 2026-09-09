/**
 * A throwaway Postgres for one run.
 *
 * Its own container and its own port, so a run cannot take down the database a suite or a dev
 * server is using. Data lives on tmpfs and dies with the container, which is the standing rule for
 * this service: metadata in RAM, no message body anywhere.
 *
 * `INVOICE_SCANNER_E2E_DATABASE_URL` points the run at an existing database instead — that is how
 * the vitest wrapper reuses the one `test/globalSetup.ts` already brought up.
 */

import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import pg from "pg"

import { applyMigrations } from "../../src/store/migrate.js"

const CONTAINER = "invoice-scanner-e2e-db"
const HERE = dirname(fileURLToPath(import.meta.url))
const AUTH_MIGRATIONS = resolve(HERE, "../../src/db/migrations")

export interface E2EDatabase {
  url: string
  close(): Promise<void>
}

async function waitForPostgres(url: string, maxWaitMs = 30_000): Promise<void> {
  const deadline = Date.now() + maxWaitMs
  for (;;) {
    try {
      const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 1_000 })
      await pool.query("SELECT 1")
      await pool.end()
      return
    } catch (err) {
      if (Date.now() > deadline) throw new Error(`postgres never became ready on ${url}: ${err}`)
      await new Promise((r) => setTimeout(r, 500))
    }
  }
}

/** The auth tables, then the store lane's — the order the service's own migration CLI uses. */
async function migrate(url: string, log: (line: string) => void): Promise<void> {
  const pool = new pg.Pool({ connectionString: url })
  try {
    for (const file of readdirSync(AUTH_MIGRATIONS)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      await pool.query(readFileSync(resolve(AUTH_MIGRATIONS, file), "utf-8"))
    }
    await applyMigrations(pool, () => {})
  } finally {
    await pool.end()
  }
  log(`migrations applied to ${url}`)
}

export async function throwawayPostgres(
  options: { port?: number; log?: (line: string) => void } = {},
): Promise<E2EDatabase> {
  const log = options.log ?? (() => {})
  const existing = process.env.INVOICE_SCANNER_E2E_DATABASE_URL?.trim()
  if (existing) {
    await migrate(existing, log)
    return { url: existing, close: async () => {} }
  }

  const port = options.port ?? Number(process.env.INVOICE_SCANNER_E2E_DB_PORT ?? 5438)
  const url = `postgres://postgres:postgres@localhost:${port}/invoice_scanner_e2e`

  execFileSync("docker", ["rm", "-f", CONTAINER], { stdio: "pipe" })
  execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      CONTAINER,
      "-e",
      "POSTGRES_USER=postgres",
      "-e",
      "POSTGRES_PASSWORD=postgres",
      "-e",
      "POSTGRES_DB=invoice_scanner_e2e",
      "-p",
      `${port}:5432`,
      "--tmpfs",
      "/var/lib/postgresql/data",
      "postgres:16-alpine",
    ],
    { stdio: "pipe" },
  )
  log(`postgres:16-alpine on ${port} (tmpfs, container ${CONTAINER})`)
  await waitForPostgres(url)
  await migrate(url, log)

  return {
    url,
    close: async () => void execFileSync("docker", ["rm", "-f", CONTAINER], { stdio: "pipe" }),
  }
}
