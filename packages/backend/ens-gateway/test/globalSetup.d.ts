/**
 * Vitest global setup — spins up a Docker Postgres container for tests.
 *
 * - Port 5433 (avoids conflict with dev DB on 5432)
 * - tmpfs storage (ephemeral, no cleanup needed)
 * - Container is removed on teardown (and stale ones are cleaned up on startup)
 */
export declare function setup(): Promise<void>;
export declare function teardown(): Promise<void>;
//# sourceMappingURL=globalSetup.d.ts.map