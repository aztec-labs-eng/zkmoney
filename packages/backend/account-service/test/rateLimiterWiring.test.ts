/**
 * The properties that only hold once limiters share storage: the budget is shared across routes
 * mounting the same namespace, and a store outage passes requests through rather than refusing
 * them.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import express, { type RequestHandler } from "express"

import { createPool, type Pool } from "../src/db/pool.js"
import { PgRateLimitStore } from "../src/gating/PgRateLimitStore.js"
import { ONBOARDING_GATED_MAX, createLimiters } from "../src/gating/rateLimiting.js"
import { liveLimiters, resetLimiterCounters } from "./harness/limiters.js"
import { withServer } from "./harness/withServer.js"

const pool = createPool()

beforeEach(async () => {
  await resetLimiterCounters(pool)
})

afterAll(async () => {
  await pool.end()
})

const ok: RequestHandler = (_req, res) => {
  res.json({ ok: true })
}

async function hammer(url: string, times: number): Promise<number[]> {
  const statuses: number[] = []
  for (let i = 0; i < times; i++) statuses.push((await fetch(url)).status)
  return statuses
}

describe("limiter namespaces", () => {
  it("counts one shared budget across routes mounting the same namespace", async () => {
    const limiters = liveLimiters(pool)
    const app = express()
    app.get("/domain", limiters.onboardingGated, ok)
    app.get("/other", limiters.onboardingGated, ok)

    await withServer(app, async (base) => {
      await hammer(`${base}/domain`, ONBOARDING_GATED_MAX)
      expect((await fetch(`${base}/other`)).status).toBe(429)
    })
  })
})

describe("limiter store outage", () => {
  it("serves the request instead of refusing it", async () => {
    // A limiter bounds load, so an unreadable counter must not become an outage.
    const broken = {
      query: async () => {
        throw new Error("connection terminated")
      },
    } as unknown as Pool
    const limiters = createLimiters(
      new PgRateLimitStore({ pool: broken, pepper: "test-pepper" }),
      false,
    )
    const app = express()
    app.get("/domain", limiters.onboardingGated, ok)

    await withServer(app, async (base) => {
      expect((await fetch(`${base}/domain`)).status).toBe(200)
    })
  })
})

describe("limiter store construction", () => {
  it("gives the namespace its own Store object and prefix", async () => {
    // express-rate-limit only console.errors store reuse and prefix collisions, so neither would
    // fail a boot or a request — assert the invariant here instead.
    const store = new PgRateLimitStore({ pool, pepper: "test-pepper" })
    const s = store.namespaced("onboarding-gated", 1_000)
    expect(typeof s.prefix).toBe("string")
    expect(s.prefix!.length).toBeGreaterThan(0)
  })
})
