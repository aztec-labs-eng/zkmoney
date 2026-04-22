/**
 * Database connection pool for the bridge relayer.
 *
 * Uses DATABASE_URL env var (standard Postgres connection string).
 * Falls back to individual PG* env vars for local development.
 */
import pg from "pg";
export declare function createPool(): pg.Pool;
export type { Pool } from "pg";
//# sourceMappingURL=pool.d.ts.map