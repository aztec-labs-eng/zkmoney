/**
 * Database connection pool for the bridge relayer.
 *
 * Uses DATABASE_URL env var (standard Postgres connection string).
 * Falls back to individual PG* env vars for local development.
 */
import pg from "pg";
const { Pool } = pg;
export function createPool() {
    const connectionString = process.env.DATABASE_URL;
    if (connectionString) {
        return new Pool({
            connectionString,
            max: 10,
        });
    }
    return new Pool({
        host: process.env.PGHOST ?? "localhost",
        port: parseInt(process.env.PGPORT ?? "5432", 10),
        database: process.env.PGDATABASE ?? "bridge_relayer",
        user: process.env.PGUSER ?? "postgres",
        password: process.env.PGPASSWORD ?? "postgres",
        max: 10,
    });
}
//# sourceMappingURL=pool.js.map