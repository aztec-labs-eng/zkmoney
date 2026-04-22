/**
 * Initialize the test database connection
 */
export declare function setupTestDatabase(): Promise<(import("drizzle-orm/node-postgres").NodePgDatabase<Record<string, unknown>> & {
    $client: import("drizzle-orm/node-postgres").NodePgClient;
}) | null>;
/**
 * Get the test database instance
 */
export declare function getTestDb(): import("drizzle-orm/node-postgres").NodePgDatabase<Record<string, unknown>> & {
    $client: import("drizzle-orm/node-postgres").NodePgClient;
};
/**
 * Clean all tables - call between tests to ensure isolation
 */
export declare function cleanDatabase(): Promise<void>;
/**
 * Create tables if they don't exist (for test setup)
 */
export declare function ensureTablesExist(): Promise<void>;
/**
 * Close the test database connection
 */
export declare function teardownTestDatabase(): Promise<void>;
/**
 * Check if database is available (for skipping tests when DB is not running)
 */
export declare function isDatabaseAvailable(): Promise<boolean>;
//# sourceMappingURL=db.d.ts.map