/**
 * Apply scripts/init-schema.sql against DATABASE_URL. The SQL file uses
 * `CREATE TABLE IF NOT EXISTS` / `CREATE UNIQUE INDEX IF NOT EXISTS` throughout
 * so it is idempotent — re-running after a successful apply is a no-op.
 *
 * Builds a pool inline rather than importing from ./index.js so the migration
 * runner doesn't transitively load the drizzle schema (and its Aztec deps)
 * during a deploy-time migration step.
 *
 * Invoked by `pnpm db:migrate`, run from a checkout against the target
 * database (staging/prod: through the bastion SSM tunnel — see
 * iac/docs/staging-deploy-runbook.md). Drizzle's own migration tooling
 * (`drizzle-kit migrate`) is unused — there's no drizzle.config in the
 * package, and init-schema.sql is the authoritative bootstrap.
 */
import { readFileSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import pg from "pg"

const { Pool } = pg
const __dirname = dirname(fileURLToPath(import.meta.url))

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

  // src/db/ → ../../scripts/init-schema.sql
  const sqlPath = resolve(__dirname, "../../scripts/init-schema.sql")
  const sql = readFileSync(sqlPath, "utf-8")

  try {
    await pool.query(sql)
    console.log("Schema applied successfully")
  } catch (error) {
    console.error("Migration failed:", error)
    process.exit(1)
  } finally {
    await pool.end()
  }
}

migrate()
