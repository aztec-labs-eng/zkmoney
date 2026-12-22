import type { Pool } from "pg"
import { expect, vi } from "vitest"

import { PgRateLimitStore } from "../../src/gating/PgRateLimitStore.js"
import { createLimiters, type AccountServiceLimiters } from "../../src/gating/rateLimiting.js"

export { disabledLimiters } from "../../src/gating/rateLimiting.js"

import { TEST_PEPPER } from "./config.js"

export function liveLimiters(pool: Pool, trustedProxyToken = ""): AccountServiceLimiters {
  return createLimiters(
    new PgRateLimitStore({ pool, pepper: TEST_PEPPER }),
    false,
    trustedProxyToken,
  )
}

export async function resetLimiterCounters(pool: Pool): Promise<void> {
  await pool.query("TRUNCATE rate_limit_counters")
}

export async function refusedClaimsReleased(pool: Pool, paid: number): Promise<void> {
  await vi.waitFor(async () => {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM rate_limit_counters WHERE namespace = 'onboarding-name-ip'`,
    )
    expect((rows[0] as { n: number }).n).toBe(paid)
  })
}
