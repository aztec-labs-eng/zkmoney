/**
 * Apply scripts/init-schema.sql — the authoritative bootstrap for this service's Postgres.
 * The file is `CREATE … IF NOT EXISTS` throughout, so re-running after a successful apply is
 * a no-op.
 *
 * Separate from migrate.ts so the test bring-up applies the same file the deploy does, rather
 * than a hand-copied DDL block that is free to drift from it.
 */
import { readFileSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import type pg from "pg"

const __dirname = dirname(fileURLToPath(import.meta.url))

export const SCHEMA_PATH = resolve(__dirname, "../../scripts/init-schema.sql")

export async function applySchema(pool: pg.Pool): Promise<void> {
  await pool.query(readFileSync(SCHEMA_PATH, "utf-8"))
}
