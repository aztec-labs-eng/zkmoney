/**
 * The properties that only hold once limiters share storage: namespaces stay separate, the
 * subject refuses before the IP does on gated routes, and a store outage passes requests through
 * rather than refusing them.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import express, { type Express, type RequestHandler } from "express"

import { createPool, type Pool } from "../src/db/pool.js"
import { PgRateLimitStore } from "../src/gating/PgRateLimitStore.js"
import {
  ONBOARDING_GATED_MAX,
  ONBOARDING_OPEN_MAX,
  SUBJECT_MAX,
  createLimiters,
} from "../src/gating/rateLimiting.js"
import type { CredentialContext } from "../src/gating/credential.js"
import { liveLimiters, resetLimiterCounters } from "./harness/limiters.js"

const pool = createPool()

beforeEach(async () => {
  await resetLimiterCounters(pool)
})

afterAll(async () => {
  await pool.end()
})

async function withServer(app: Express, fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    await fn(base)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/** Stamps a verified subject the way the credential gate would, for the post-gate limiter. */
const asSubject =
  (subject: string): RequestHandler =>
  (req, _res, next) => {
    ;(req as express.Request & CredentialContext).credentialSubject = subject
    next()
  }

const ok: RequestHandler = (_req, res) => {
  res.json({ ok: true })
}

async function hammer(url: string, times: number): Promise<number[]> {
  const statuses: number[] = []
  for (let i = 0; i < times; i++) statuses.push((await fetch(url)).status)
  return statuses
}

describe("limiter namespaces", () => {
  it("keeps the credential-issuing routes off the gated budget", async () => {
    // Exhausting an ungated route must not deny the routes onboarding actually depends on —
    // they were separate before the store was shared, and they stay separate after.
    const limiters = liveLimiters(pool)
    const app = express()
    app.get("/attest", limiters.openAttest, ok)
    app.get("/domain", limiters.onboardingGated, ok)

    await withServer(app, async (base) => {
      const attest = await hammer(`${base}/attest`, ONBOARDING_OPEN_MAX + 1)
      expect(attest.filter((s) => s === 429).length).toBeGreaterThan(0)
      expect((await fetch(`${base}/domain`)).status).toBe(200)
    })
  })

  it("counts one budget across routes that share a namespace", async () => {
    // The gated routes deliberately DO share, which is what the raised budget pays for.
    const limiters = liveLimiters(pool)
    const app = express()
    app.get("/domain", limiters.onboardingGated, ok)
    app.get("/sponsor", limiters.onboardingGated, ok)

    await withServer(app, async (base) => {
      await hammer(`${base}/domain`, ONBOARDING_GATED_MAX)
      expect((await fetch(`${base}/sponsor`)).status).toBe(429)
    })
  })

  it("refuses one client on its subject before its own IP budget runs out", async () => {
    // The ordering the budgets encode, scoped to a single caller. It does NOT protect a client
    // sharing an address: the IP limiter is pre-gate, so a neighbour can spend `onboarding-gated`
    // with requests that never reach the gate — see the test below.
    expect(SUBJECT_MAX).toBeLessThan(ONBOARDING_GATED_MAX)

    const limiters = liveLimiters(pool)
    const app = express()
    app.get("/sponsor", limiters.onboardingGated, asSubject("x-session:alice"), limiters.subject, ok)

    await withServer(app, async (base) => {
      const statuses = await hammer(`${base}/sponsor`, SUBJECT_MAX + 1)
      expect(statuses.filter((s) => s === 200)).toHaveLength(SUBJECT_MAX)
      expect(statuses.at(-1)).toBe(429)
      // The IP budget still has room — so the refusal came from the subject.
      expect(statuses.filter((s) => s === 429)).toHaveLength(1)
    })
  })

  it("lets a shared address exhaust the gated budget pre-gate — a known limit of IP keying", async () => {
    // Pins the honest boundary: the IP limiter runs before the credential gate, so requests that
    // never authenticate still spend it. A caller sharing that address is refused with its own
    // subject bucket empty. Only an identity-keyed bound can fix this, which is the subject
    // limiter's and the sponsorship quota's job — not this limiter's.
    const limiters = liveLimiters(pool)
    const app = express()
    app.get("/unauthenticated", limiters.onboardingGated, (_req, res) => {
      res.status(401).json({ error: "missing credentials" })
    })
    app.get("/sponsor", limiters.onboardingGated, asSubject("x-session:victim"), limiters.subject, ok)

    await withServer(app, async (base) => {
      const burst = await hammer(`${base}/unauthenticated`, ONBOARDING_GATED_MAX)
      expect(burst.every((s) => s === 401)).toBe(true)
      expect((await fetch(`${base}/sponsor`)).status).toBe(429)
    })
  })

  it("gives each subject its own budget behind one address", async () => {
    const limiters = liveLimiters(pool)
    const app = express()
    app.get("/a", asSubject("x-session:alice"), limiters.subject, ok)
    app.get("/b", asSubject("x-session:bob"), limiters.subject, ok)

    await withServer(app, async (base) => {
      await hammer(`${base}/a`, SUBJECT_MAX)
      expect((await fetch(`${base}/a`)).status).toBe(429)
      expect((await fetch(`${base}/b`)).status).toBe(200)
    })
  })
})

describe("limiter store outage", () => {
  it("serves the request instead of refusing it", async () => {
    // A limiter bounds load, so an unreadable counter must not become an outage. This is the
    // opposite of the sponsorship quota, which fails closed because it bounds money.
    const broken = {
      query: vi.fn(async () => {
        throw new Error("connection terminated")
      }),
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
  it("gives every namespace its own Store object and prefix", async () => {
    // express-rate-limit only console.errors store reuse and prefix collisions, so neither would
    // fail a boot or a request — assert the invariant here instead.
    const store = new PgRateLimitStore({ pool, pepper: "test-pepper" })
    const names = ["open:attest", "open:xauth-start", "onboarding-gated", "subject", "receipt"]
    const stores = names.map((n) => store.namespaced(n, 1_000))

    expect(new Set(stores.map((s) => s.prefix)).size).toBe(names.length)
    expect(new Set(stores).size).toBe(names.length)
    expect(stores.every((s) => typeof s.prefix === "string" && s.prefix!.length > 0)).toBe(true)
  })
})
