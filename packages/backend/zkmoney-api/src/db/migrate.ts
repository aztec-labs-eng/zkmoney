/**
 * Apply SQL migrations from src/db/migrations/ in lexical order. Every statement is guarded with
 * `IF NOT EXISTS`, so re-running is a no-op. Mirrors account-service/src/db/migrate.ts.
 */
import { readFileSync, readdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { createPool } from "./pool.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

async function migrate() {
  const pool = createPool()
  const migrationsDir = resolve(__dirname, "migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()

  try {
    for (const file of files) {
      await pool.query(readFileSync(resolve(migrationsDir, file), "utf-8"))
      console.log(`Migration ${file} applied`)
    }
    console.log("All migrations complete")
  } catch (error) {
    console.error("Migration failed:", error)
    process.exit(1)
  } finally {
    await pool.end()
  }
}

migrate()
