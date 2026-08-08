/** `pnpm db:migrate` — apply the migrations in src/db/migrations/ against DATABASE_URL. */
import { applyMigrations } from "./applyMigrations.js"
import { createPool } from "./pool.js"

async function migrate() {
  const pool = createPool()
  try {
    await applyMigrations(pool)
    console.log("All migrations complete")
  } catch (error) {
    console.error("Migration failed:", error)
    process.exit(1)
  } finally {
    await pool.end()
  }
}

migrate()
