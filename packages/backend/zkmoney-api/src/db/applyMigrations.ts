/**
 * Apply the migrations in src/db/migrations/ through Drizzle's migrator: it maintains the
 * `drizzle.__drizzle_migrations` ledger, so each file runs exactly once, in journal order, and a
 * re-run is a no-op without every statement having to be idempotent.
 *
 * Separate from migrate.ts so the test bring-up drives this runner rather than reimplementing it.
 */
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { drizzle } from "drizzle-orm/node-postgres"
import { migrate as drizzleMigrate } from "drizzle-orm/node-postgres/migrator"
import type pg from "pg"

const __dirname = dirname(fileURLToPath(import.meta.url))

export async function applyMigrations(pool: pg.Pool): Promise<void> {
  await drizzleMigrate(drizzle(pool), { migrationsFolder: resolve(__dirname, "migrations") })
}
