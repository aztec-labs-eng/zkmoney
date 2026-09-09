/**
 * The invoice tables, applied from src/store/migrations in lexical order.
 *
 * A library function, not a second CLI: the service's one migration command (src/db/migrate.ts)
 * calls it after the auth tables, so a deploy cannot bring up a service that can connect a mailbox
 * and not store what it finds. Re-applied on every run, so every file is idempotent on its own.
 */
import { readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Pool } from "pg"

const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), "migrations")

export function migrationFiles(): string[] {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
}

export async function applyMigrations(
  pool: Pool,
  log: (message: string) => void = console.log,
): Promise<void> {
  // Deploy-time DDL scans live tables and must not die at the request pool's statement_timeout.
  const client = await pool.connect()
  try {
    await client.query("SET statement_timeout = 0")
    for (const file of migrationFiles()) {
      try {
        await client.query(readFileSync(resolve(migrationsDir, file), "utf-8"))
        log(`Migration ${file} applied successfully`)
      } catch (err: any) {
        if (err?.message?.includes("already exists") || err?.message?.includes("does not exist")) {
          log(`Migration ${file} already applied, skipping — ${err.message}`)
        } else {
          throw err
        }
      }
    }
  } finally {
    client.release()
  }
}
