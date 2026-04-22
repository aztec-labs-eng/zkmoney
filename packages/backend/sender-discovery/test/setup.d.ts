/**
 * Test setup utilities for sender-discovery.
 *
 * Requires a running Postgres on port 5434 (docker compose up -d).
 * Creates tables if they don't exist, truncates between tests.
 */
/**
 * Run migrations using the app's own pool (same pool the routes use).
 * This avoids dual-pool issues — there's only one connection pool.
 */
export declare function setupTestDatabase(): Promise<void>;
export declare function truncateAll(): Promise<void>;
export declare function teardownTestDatabase(): Promise<void>;
export declare function isDatabaseAvailable(): Promise<boolean>;
//# sourceMappingURL=setup.d.ts.map