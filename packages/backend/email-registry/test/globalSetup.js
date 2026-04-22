/**
 * Vitest global setup — spins up a Docker Postgres container for tests.
 *
 * - Port 5435 (distinct from dev DB on 5433 and other packages' test DBs)
 * - tmpfs storage (ephemeral, no cleanup needed)
 * - Container is removed on teardown (and stale ones are cleaned up on startup)
 */
import { execSync } from "node:child_process";
import pg from "pg";
const CONTAINER_NAME = "email-registry-test-db";
const HOST_PORT = 5435;
const DB_USER = "postgres";
const DB_PASS = "postgres";
const DB_NAME = "email_registry_test";
const DATABASE_URL = `postgres://${DB_USER}:${DB_PASS}@localhost:${HOST_PORT}/${DB_NAME}`;
export async function setup() {
    try {
        execSync(`docker rm -f ${CONTAINER_NAME} 2>/dev/null || true`, { stdio: "pipe" });
        execSync([
            "docker run -d",
            `--name ${CONTAINER_NAME}`,
            `-e POSTGRES_USER=${DB_USER}`,
            `-e POSTGRES_PASSWORD=${DB_PASS}`,
            `-e POSTGRES_DB=${DB_NAME}`,
            `-p ${HOST_PORT}:5432`,
            "--tmpfs /var/lib/postgresql/data",
            "postgres:16-alpine",
        ].join(" "), { stdio: "pipe" });
        await waitForPostgres();
        await createTables();
        process.env.DATABASE_URL = DATABASE_URL;
    }
    catch {
        console.warn("[globalSetup] Docker not available — skipping Postgres setup. Tests requiring DB will fail.");
    }
}
export async function teardown() {
    try {
        execSync(`docker stop ${CONTAINER_NAME} && docker rm ${CONTAINER_NAME}`, { stdio: "pipe" });
    }
    catch {
        // Best-effort — container may already be gone
    }
}
async function createTables() {
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    try {
        await pool.query(`
      CREATE TABLE IF NOT EXISTS escrow_records (
        id SERIAL PRIMARY KEY,
        network_id VARCHAR(255) NOT NULL,
        contract_address VARCHAR(66) NOT NULL,
        tx_hash VARCHAR(66) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW() NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS escrow_network_contract_idx
        ON escrow_records(network_id, contract_address);

      CREATE TABLE IF NOT EXISTS jwk_ids (
        id SERIAL PRIMARY KEY,
        network_id VARCHAR(255) NOT NULL,
        jwk_id VARCHAR(66) NOT NULL,
        last_updated TIMESTAMP DEFAULT NOW() NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS jwk_network_id_idx
        ON jwk_ids(network_id, jwk_id);

      CREATE TABLE IF NOT EXISTS sub_hash_mappings (
        id SERIAL PRIMARY KEY,
        network_id VARCHAR(255) NOT NULL,
        email_hash VARCHAR(66) NOT NULL,
        sub_hash VARCHAR(66) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW() NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS subhash_network_email_idx
        ON sub_hash_mappings(network_id, email_hash);
    `);
    }
    finally {
        await pool.end();
    }
}
async function waitForPostgres(maxWaitMs = 30_000) {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
        try {
            const pool = new pg.Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1_000 });
            await pool.query("SELECT 1");
            await pool.end();
            return;
        }
        catch {
            await new Promise((r) => setTimeout(r, 500));
        }
    }
    throw new Error(`Postgres did not become ready on port ${HOST_PORT} within ${maxWaitMs}ms`);
}
//# sourceMappingURL=globalSetup.js.map