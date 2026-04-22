/**
 * Shared Postgres test helper.
 *
 * Provides a single pool and migration setup for all Pg store tests.
 * Call setupTestDb() in beforeAll and teardownTestDb() in afterAll.
 */
import pg from "pg";
export declare function getPool(): pg.Pool;
export declare function setupTestDb(): Promise<pg.Pool>;
export declare function truncateAll(): Promise<void>;
export declare function teardownTestDb(): Promise<void>;
//# sourceMappingURL=pgTestHelper.d.ts.map