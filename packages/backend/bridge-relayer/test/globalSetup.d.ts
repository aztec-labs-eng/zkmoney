/**
 * Vitest global setup — spins up a Docker Postgres container for E2E tests.
 *
 * - Port 5434 (avoids conflict with dev DB on 5432 and ens-gateway tests on 5433)
 * - tmpfs storage (ephemeral, no cleanup needed)
 * - Container is removed on teardown (and stale ones are cleaned up on startup)
 * - Runs migrations for both ens-gateway and bridge-relayer schemas
 */
export declare function setup(): Promise<void>;
export declare function teardown(): Promise<void>;
//# sourceMappingURL=globalSetup.d.ts.map