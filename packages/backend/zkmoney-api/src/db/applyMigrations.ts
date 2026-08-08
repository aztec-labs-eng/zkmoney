/**
 * Apply SQL migrations from src/db/migrations/ in lexical order. Every statement is guarded with
 * `IF NOT EXISTS`, so re-running is a no-op. Mirrors account-service/src/db/applyMigrations.ts,
 * minus its already-applied error heuristic — nothing here needs one.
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
    await pool.query(readFileSync(resolve(migrationsDir, file), "utf-8"))
    console.log(`Migration ${file} applied`)
  }
}
