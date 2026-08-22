/**
 * Ledgered migration runner: src/db/migrations/*.sql apply in lexical order, once each, recorded in
 * schema_migrations. An advisory lock serializes concurrent runs; each file runs in its own
 * transaction, so a failure leaves no partial DDL and no ledger row. On a pre-ledger database the
 * first run re-executes every file (all are idempotent by construction) and records them.
 * Mirrors zkmoney-api/src/db/applyMigrations.ts and launch-campaign-web's migrate().
 */
import { readFileSync, readdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import type pg from "pg"

const __dirname = dirname(fileURLToPath(import.meta.url))

// Same key as launch-campaign's runner; the advisory-lock keyspace is per-database, so services
// sharing an RDS instance cannot collide.
const MIGRATION_LOCK_KEY = 727001

/** Applies pending migrations; returns the file names it ran. */
export async function applyMigrations(
  pool: pg.Pool,
  migrationsDir = resolve(__dirname, "migrations"),
): Promise<string[]> {
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()

  const client = await pool.connect()
  try {
    // createPool's 5s statement_timeout would kill lock waits and long DDL.
    await client.query("SET statement_timeout = 0")
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY])
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    )
    const applied = new Set(
      (await client.query("SELECT name FROM schema_migrations")).rows.map(
        (r: { name: string }) => r.name,
      ),
    )
    const ran: string[] = []
    for (const file of files) {
      if (applied.has(file)) continue
      const sql = readFileSync(resolve(migrationsDir, file), "utf-8")
      // `CREATE INDEX CONCURRENTLY` (009) refuses to run inside a transaction block, and Postgres
      // wraps a multi-statement simple query in an implicit one — so a marker file must be a single
      // statement, runs without the wrapper, and trades rollback for it. The ledger row still lands
      // only after success.
      if (sql.startsWith("-- no-transaction")) {
        await client.query(sql)
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file])
      } else {
        await client.query("BEGIN")
        try {
          await client.query(sql)
          await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file])
          await client.query("COMMIT")
        } catch (err) {
          await client.query("ROLLBACK")
          throw err
        }
      }
      console.log(`Migration ${file} applied`)
      ran.push(file)
    }
    return ran
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {})
    // One-shot session (lifted timeout, possibly mid-failure): destroy instead of recycling.
    client.release(true)
  }
}
