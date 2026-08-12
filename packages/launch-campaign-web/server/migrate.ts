import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { Db } from "./db"

export interface MigrationFile {
  name: string
  sql: string
}

// Migrations are per-dialect .sql files applied in filename order and recorded
// in schema_migrations, so re-running is a no-op.
export function listMigrations(
  dialect: "sqlite" | "postgres",
  dir = join(process.cwd(), "migrations", dialect),
): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") }))
}

/** Applies pending migrations; returns the names it ran. */
export async function migrate(db: Db, files?: MigrationFile[]): Promise<string[]> {
  const migrations = files ?? listMigrations(db.kind)
  if (db.kind === "sqlite") {
    const d = db.database
    d.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))",
    )
    const applied = new Set(
      (d.prepare("SELECT name FROM schema_migrations").all() as { name: string }[]).map((r) => r.name),
    )
    const ran: string[] = []
    for (const m of migrations) {
      if (applied.has(m.name)) continue
      d.exec("BEGIN")
      try {
        d.exec(m.sql)
        d.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(m.name)
        d.exec("COMMIT")
      } catch (error) {
        d.exec("ROLLBACK")
        throw error
      }
      ran.push(m.name)
    }
    return ran
  }

  const client = await db.pool.connect()
  try {
    // Session-scoped advisory lock so concurrent migrate runs serialize.
    await client.query("SELECT pg_advisory_lock(727001)")
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    )
    const applied = new Set(
      (await client.query("SELECT name FROM schema_migrations")).rows.map((r: { name: string }) => r.name),
    )
    const ran: string[] = []
    for (const m of migrations) {
      if (applied.has(m.name)) continue
      await client.query("BEGIN")
      try {
        await client.query(m.sql)
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [m.name])
        await client.query("COMMIT")
      } catch (error) {
        await client.query("ROLLBACK")
        throw error
      }
      ran.push(m.name)
    }
    await client.query("SELECT pg_advisory_unlock(727001)")
    return ran
  } finally {
    client.release()
  }
}
