/**
 * Database connection pool for the ENS gateway.
 *
 * Uses DATABASE_URL env var (standard Postgres connection string).
 * Falls back to localhost defaults for local development.
 */
import pg from "pg";
export declare function createPool(): pg.Pool;
export type { Pool } from "pg";
//# sourceMappingURL=pool.d.ts.map