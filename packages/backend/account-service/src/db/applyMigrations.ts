/**
 * Apply SQL migrations from src/db/migrations/ in lexical order. Idempotent —
 * each file uses `IF NOT EXISTS`, and any `already exists` / `does not exist`
 * error is treated as a skip. Mirrors zkmoney-api/src/db/applyMigrations.ts.
 *
 * Separate from migrate.ts so the test bring-up can drive this runner instead of
 * reimplementing the loop: a second apply loop is free to diverge from the one
 * that runs against a real database.
 */
import { readFileSync, readdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import type pg from "pg"

const __dirname = dirname(fileURLToPath(import.meta.url))

export async function applyMigrations(pool: pg.Pool): Promise<void> {
  const migrationsDir = resolve(__dirname, "migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()

  for (const file of files) {
    const sql = readFileSync(resolve(migrationsDir, file), "utf-8")
    try {
      await pool.query(sql)
      console.log(`Migration ${file} applied successfully`)
    } catch (err: any) {
      if (err.message?.includes("already exists") || err.message?.includes("does not exist")) {
        // Raw message included: this heuristic cannot tell a re-applied CREATE from a data
        // migration that silently did nothing because its table was missing.
        console.log(`Migration ${file} already applied, skipping — ${err.message}`)
      } else {
        throw err
      }
    }
  }
}
