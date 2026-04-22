import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { escrowRecords, jwkIds, subHashMappings } from "../../src/db/schema.js";
import { sql } from "drizzle-orm";
const { Pool } = pg;
// Test database URL - uses the same docker-compose PostgreSQL
const TEST_DATABASE_URL = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5433/email_registry";
// Create a separate pool for tests
let testPool = null;
let testDb = null;
/**
 * Initialize the test database connection
 */
export async function setupTestDatabase() {
    if (!testPool) {
        testPool = new Pool({
            connectionString: TEST_DATABASE_URL,
            max: 5,
        });
        testDb = drizzle(testPool);
    }
    return testDb;
}
/**
 * Get the test database instance
 */
export function getTestDb() {
    if (!testDb) {
        throw new Error("Test database not initialized. Call setupTestDatabase() first.");
    }
    return testDb;
}
/**
 * Clean all tables - call between tests to ensure isolation
 */
export async function cleanDatabase() {
    if (!testDb) {
        throw new Error("Test database not initialized. Call setupTestDatabase() first.");
    }
    // Delete all records from all tables
    await testDb.delete(escrowRecords);
    await testDb.delete(jwkIds);
    await testDb.delete(subHashMappings);
}
/**
 * Create tables if they don't exist (for test setup)
 */
export async function ensureTablesExist() {
    if (!testDb) {
        throw new Error("Test database not initialized. Call setupTestDatabase() first.");
    }
    // Create tables using raw SQL if they don't exist
    await testDb.execute(sql `
    CREATE TABLE IF NOT EXISTS escrow_records (
      id SERIAL PRIMARY KEY,
      network_id VARCHAR(255) NOT NULL,
      contract_address VARCHAR(66) NOT NULL,
      tx_hash VARCHAR(66) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW() NOT NULL
    )
  `);
    await testDb.execute(sql `
    CREATE UNIQUE INDEX IF NOT EXISTS escrow_network_contract_idx
    ON escrow_records(network_id, contract_address)
  `);
    await testDb.execute(sql `
    CREATE TABLE IF NOT EXISTS jwk_ids (
      id SERIAL PRIMARY KEY,
      network_id VARCHAR(255) NOT NULL,
      jwk_id VARCHAR(66) NOT NULL,
      last_updated TIMESTAMP DEFAULT NOW() NOT NULL
    )
  `);
    await testDb.execute(sql `
    CREATE UNIQUE INDEX IF NOT EXISTS jwk_network_id_idx
    ON jwk_ids(network_id, jwk_id)
  `);
    await testDb.execute(sql `
    CREATE TABLE IF NOT EXISTS sub_hash_mappings (
      id SERIAL PRIMARY KEY,
      network_id VARCHAR(255) NOT NULL,
      email_hash VARCHAR(66) NOT NULL,
      sub_hash VARCHAR(66) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW() NOT NULL
    )
  `);
    await testDb.execute(sql `
    CREATE UNIQUE INDEX IF NOT EXISTS subhash_network_email_idx
    ON sub_hash_mappings(network_id, email_hash)
  `);
}
/**
 * Close the test database connection
 */
export async function teardownTestDatabase() {
    if (testPool) {
        await testPool.end();
        testPool = null;
        testDb = null;
    }
}
/**
 * Check if database is available (for skipping tests when DB is not running)
 */
export async function isDatabaseAvailable() {
    try {
        const pool = new Pool({
            connectionString: TEST_DATABASE_URL,
            connectionTimeoutMillis: 3000,
        });
        const client = await pool.connect();
        client.release();
        await pool.end();
        return true;
    }
    catch {
        return false;
    }
}
//# sourceMappingURL=db.js.map