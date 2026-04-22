/**
 * Vitest global setup — spins up a Docker Postgres container for E2E tests.
 *
 * - Port 5434 (avoids conflict with dev DB on 5432 and ens-gateway tests on 5433)
 * - tmpfs storage (ephemeral, no cleanup needed)
 * - Container is removed on teardown (and stale ones are cleaned up on startup)
 * - Runs migrations for both ens-gateway and bridge-relayer schemas
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import pg from "pg";
const CONTAINER_NAME = "bridge-relayer-test-db";
const HOST_PORT = 5434;
const DB_USER = "postgres";
const DB_PASS = "postgres";
const DB_NAME = "bridge_relayer_test";
const DATABASE_URL = `postgres://${DB_USER}:${DB_PASS}@localhost:${HOST_PORT}/${DB_NAME}`;
export async function setup() {
    try {
        // Remove stale container from a previous crashed run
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
        // Run migrations for both schemas
        const pool = new pg.Pool({ connectionString: DATABASE_URL });
        // 1. ENS gateway migrations (needed for stealth address store, user store)
        const ensGatewayMigrationsDir = path.join(import.meta.dirname, "../../ens-gateway/src/db/migrations");
        if (fs.existsSync(ensGatewayMigrationsDir)) {
            const migrationFiles = fs.readdirSync(ensGatewayMigrationsDir).filter((f) => f.endsWith(".sql")).sort();
            for (const file of migrationFiles) {
                const sql = fs.readFileSync(path.join(ensGatewayMigrationsDir, file), "utf-8");
                await pool.query(sql);
            }
        }
        // 2. Bridge relayer migrations
        const relayerMigrationsDir = path.join(import.meta.dirname, "../src/db/migrations");
        if (fs.existsSync(relayerMigrationsDir)) {
            const migrationFiles = fs.readdirSync(relayerMigrationsDir).filter((f) => f.endsWith(".sql")).sort();
            for (const file of migrationFiles) {
                const sql = fs.readFileSync(path.join(relayerMigrationsDir, file), "utf-8");
                await pool.query(sql);
            }
        }
        await pool.end();
        process.env.DATABASE_URL = DATABASE_URL;
    }
    catch {
        console.warn("[globalSetup] Docker not available — skipping Postgres setup. E2E tests requiring DB will fail.");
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