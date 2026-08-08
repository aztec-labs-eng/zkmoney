/**
 * `pnpm db:migrate` — apply scripts/init-schema.sql against DATABASE_URL.
 *
 * Builds a pool inline rather than importing from ./index.js so the migration runner doesn't
 * transitively load the drizzle schema (and its Aztec deps) during a deploy-time migration step.
 * Drizzle's own migration tooling is unused — there is no drizzle.config in the package.
 */
import pg from "pg"
import { applySchema } from "./applySchema.js"

const { Pool } = pg

async function migrate() {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    console.error("DATABASE_URL is not set")
    process.exit(1)
  }
  // RDS cert is Amazon-CA-signed (rejected by Node's default trust store);
  // private subnet, so encrypt without verifying. Plaintext-local hosts
  // (localhost, loopback, dotless compose service names like postgres):
  // ssl off.
  const pool = new Pool({
    connectionString,
    max: 2,
    ssl: /@(localhost|127\.0\.0\.1|postgres[^.:/]*)[:/]/.test(connectionString)
      ? false
      : { rejectUnauthorized: false },
  })

  try {
    await applySchema(pool)
    console.log("Schema applied successfully")
  } catch (error) {
    console.error("Migration failed:", error)
    process.exit(1)
  } finally {
    await pool.end()
  }
}

migrate()
