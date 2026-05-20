/**
 * Apply SQL migrations from src/db/migrations/ in lexical order against the
 * pool returned by createPool() (reads DATABASE_URL). Idempotent — re-running
 * after a successful apply is a no-op because each migration's
 * `relation already exists` / `column already exists` error is treated as a
 * skip. Mirror of packages/backend/sender-discovery/src/db/migrate.ts.
 *
 * Invoked by `pnpm db:migrate` and by the deploy workflow's
 * `docker compose run --rm ens-gateway pnpm db:migrate` step before bringing
 * the HTTP service up.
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
      const sql = readFileSync(resolve(migrationsDir, file), "utf-8")
      try {
        await pool.query(sql)
        console.log(`Migration ${file} applied successfully`)
      } catch (err: any) {
        if (err.message?.includes("already exists") || err.message?.includes("does not exist")) {
          console.log(`Migration ${file} already applied, skipping`)
        } else {
          throw err
        }
      }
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
