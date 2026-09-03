/**
 * Limiter wiring for tests. Counters are now shared storage, so they outlive a single test —
 * anything exercising a live limiter must reset them, and anything NOT exercising limiters should
 * mount pass-throughs rather than inherit another test's count.
 */

import type { Pool } from "pg"

import { PgRateLimitStore } from "../../src/gating/PgRateLimitStore.js"
import { createLimiters, type AccountServiceLimiters } from "../../src/gating/rateLimiting.js"

export { disabledLimiters } from "../../src/gating/rateLimiting.js"

import { TEST_PEPPER } from "./config.js"

/** Real limiters over the throwaway Postgres, for tests that assert on budgets. */
export function liveLimiters(pool: Pool, trustedProxyToken = ""): AccountServiceLimiters {
  return createLimiters(
    new PgRateLimitStore({ pool, pepper: TEST_PEPPER }),
    false,
    trustedProxyToken,
  )
}

/** Reset every counter. Call in `beforeEach` wherever a live limiter is mounted. */
export async function resetLimiterCounters(pool: Pool): Promise<void> {
  await pool.query("TRUNCATE rate_limit_counters")
}
