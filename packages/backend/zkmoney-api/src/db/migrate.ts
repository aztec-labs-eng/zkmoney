/** CLI: apply pending migrations through the ledgered runner. Mirrors account-service/src/db/migrate.ts. */
import { createPool } from "./pool.js"
import { applyMigrations } from "./applyMigrations.js"

async function migrate() {
  const pool = createPool()
  try {
    const ran = await applyMigrations(pool)
    console.log(ran.length ? `Applied ${ran.length} migration(s)` : "No pending migrations")
  } catch (error) {
    console.error("Migration failed:", error)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}

migrate()
