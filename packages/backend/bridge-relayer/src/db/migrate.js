/**
 * Programmatic migration runner for the bridge relayer.
 *
 * Reads SQL files from the migrations/ directory in sorted order and applies
 * each one exactly once, tracked via a schema_migrations table.
 *
 * Usage:
 *   import { migrate } from "./db/migrate.js"
 *   await migrate(pool)
 */
import { readdir, readFile } from "fs/promises";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, "migrations");
/**
 * Ensures the schema_migrations tracking table exists.
 */
async function ensureMigrationsTable(pool) {
    await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   TEXT        PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}
/**
 * Returns the set of migration filenames that have already been applied.
 */
async function appliedMigrations(pool) {
    const result = await pool.query("SELECT filename FROM schema_migrations");
    return new Set(result.rows.map((row) => row.filename));
}
/**
 * Applies all pending SQL migrations from the migrations/ directory.
 * Each migration runs in its own transaction.
 * Already-applied migrations are skipped via the schema_migrations table.
 */
export async function migrate(pool) {
    await ensureMigrationsTable(pool);
    const applied = await appliedMigrations(pool);
    const files = (await readdir(MIGRATIONS_DIR))
        .filter((f) => f.endsWith(".sql"))
        .sort();
    for (const filename of files) {
        if (applied.has(filename)) {
            continue;
        }
        const sql = await readFile(join(MIGRATIONS_DIR, filename), "utf-8");
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await client.query(sql);
            await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [filename]);
            await client.query("COMMIT");
        }
        catch (err) {
            await client.query("ROLLBACK");
            throw new Error(`Migration ${filename} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        finally {
            client.release();
        }
    }
}
//# sourceMappingURL=migrate.js.map