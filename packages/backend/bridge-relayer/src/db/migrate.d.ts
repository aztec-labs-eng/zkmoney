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
import type { Pool } from "pg";
/**
 * Applies all pending SQL migrations from the migrations/ directory.
 * Each migration runs in its own transaction.
 * Already-applied migrations are skipped via the schema_migrations table.
 */
export declare function migrate(pool: Pool): Promise<void>;
//# sourceMappingURL=migrate.d.ts.map