/**
 * The properties that only hold once limiters share storage: the budget is shared across routes
 * mounting the same namespace, and a store outage passes requests through rather than refusing
 * them.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import express, { type RequestHandler } from "express"

import { createPool, type Pool } from "../../src/db/pool.js"
import { PgRateLimitStore } from "../../src/gating/PgRateLimitStore.js"
import {
  AVAILABILITY_MAX,
  DRAW_MAX,
  DRAW_REPLICA_MAX,
  ONBOARDING_GATED_MAX,
  ONBOARDING_REQUEST_MAX,
  createLimiters,
} from "../../src/gating/rateLimiting.js"
import { liveLimiters, resetLimiterCounters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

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

describe("onboarding budget", () => {
  const name = (i: number) => `0x${i.toString(16).padStart(64, "0")}`

  const signApp = () => {
    const app = express()
    app.use(express.json())
    app.post("/sign", liveLimiters(pool).onboardingGated, ok)
    return app
  }

  const post = (base: string, body: unknown): Promise<Response> =>
    fetch(`${base}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })

  it("charges per distinct name, so a retry of a charged name outlives the budget", async () => {
    await withServer(signApp(), async (base) => {
      for (let i = 0; i < ONBOARDING_GATED_MAX; i++) {
        expect((await post(base, { nameHash: name(i) })).status).toBe(200)
      }
      expect((await post(base, { nameHash: name(ONBOARDING_GATED_MAX) })).status).toBe(429)
      // The client re-issuing its own claim must not be locked out of the name it paid for.
      expect((await post(base, { nameHash: name(0) })).status).toBe(200)
    })
  })

  it("keeps refusing a name it refused, so a 429 cannot be replayed past the budget", async () => {
    await withServer(signApp(), async (base) => {
      for (let i = 0; i < ONBOARDING_GATED_MAX; i++) {
        expect((await post(base, { nameHash: name(i) })).status).toBe(200)
      }
      const fresh = name(ONBOARDING_GATED_MAX)
      expect((await post(base, { nameHash: fresh })).status).toBe(429)
      expect((await post(base, { nameHash: fresh })).status).toBe(429)
    })
  })

  it("charges every request that carries no name the limiter can recognise", async () => {
    await withServer(signApp(), async (base) => {
      for (let i = 0; i < ONBOARDING_GATED_MAX; i++) {
        expect((await post(base, { nameHash: "not-a-hash" })).status).toBe(200)
      }
      expect((await post(base, { nameHash: "not-a-hash" })).status).toBe(429)
    })
  })
})

describe("onboarding request ceiling", () => {
  // Names ride free once charged, so without a ceiling in front a single charged name could be
  // retried without limit — and every retry still costs credential recovery, an L1 clock read,
  // ledger work and a signature.
  it("bounds free retries of an already charged name", async () => {
    const app = express()
    app.use(express.json())
    app.post("/sign", liveLimiters(pool).onboardingGated, ok)
    const nameHash = `0x${"aa".repeat(32)}`
    const post = (base: string) =>
      fetch(`${base}/sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nameHash }),
      })

    await withServer(app, async (base) => {
      for (let i = 0; i < ONBOARDING_REQUEST_MAX; i++) expect((await post(base)).status).toBe(200)
      expect((await post(base)).status).toBe(429)
    })
  })
})

describe("request ceiling alone", () => {
  const name = (i: number) => `0x${i.toString(16).padStart(64, "0")}`

  const app = () => {
    const limiters = liveLimiters(pool)
    const a = express()
    a.use(express.json())
    a.post("/sign", limiters.onboardingGated, ok)
    a.post("/golden-ticket", limiters.onboardingRequests, ok)
    a.post("/reservation", limiters.onboardingRequests, ok)
    return a
  }

  const post = (base: string, path: string, body: unknown): Promise<Response> =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })

  it("never spends the name budget, however many nameless requests come first", async () => {
    await withServer(app(), async (base) => {
      for (let i = 0; i < ONBOARDING_GATED_MAX + 3; i++) {
        expect((await post(base, "/golden-ticket", { keyId: "k" })).status).toBe(200)
        expect((await post(base, "/reservation", { keyId: "k" })).status).toBe(200)
      }
      for (let i = 0; i < ONBOARDING_GATED_MAX; i++) {
        expect((await post(base, "/sign", { nameHash: name(i) })).status).toBe(200)
      }
    })
  })

  it("shares the ceiling with signing", async () => {
    await withServer(app(), async (base) => {
      for (let i = 0; i < ONBOARDING_REQUEST_MAX - 1; i++) {
        expect((await post(base, "/golden-ticket", { keyId: "k" })).status).toBe(200)
      }
      expect((await post(base, "/sign", { nameHash: name(0) })).status).toBe(200)
      expect((await post(base, "/reservation", { keyId: "k" })).status).toBe(429)
      expect((await post(base, "/sign", { nameHash: name(0) })).status).toBe(429)
    })
  })
})

describe("draw budget", () => {
  it("refuses draws past its own budget without spending the availability budget", async () => {
    const limiters = liveLimiters(pool)
    const app = express()
    app.get("/draw", limiters.draw, ok)
    app.get("/available", limiters.availability, ok)
    await withServer(app, async (base) => {
      expect(await hammer(`${base}/draw`, DRAW_MAX + 1)).toEqual([
        ...Array<number>(DRAW_MAX).fill(200),
        429,
      ])
      expect(await hammer(`${base}/available`, AVAILABILITY_MAX + 1)).toEqual([
        ...Array<number>(AVAILABILITY_MAX).fill(200),
        429,
      ])
    })
  })
})

describe("draw budget across addresses", () => {
  const TOKEN = "shared-proxy-token"
  const asViewer = (ip: string) => ({
    "x-obsidion-proxy-token": TOKEN,
    "x-obsidion-viewer-ip": ip,
  })

  it("shares one budget across an IPv6 /64", async () => {
    const app = express()
    app.get("/draw", liveLimiters(pool, TOKEN).draw, ok)
    await withServer(app, async (base) => {
      const draw = (ip: string) => fetch(`${base}/draw`, { headers: asViewer(ip) })
      for (let i = 1; i <= DRAW_MAX; i++)
        expect((await draw(`2001:db8:1:2::${i}`)).status).toBe(200)
      expect((await draw("2001:db8:1:2::ff")).status).toBe(429)
      expect((await draw("2001:db8:1:3::1")).status).toBe(200)
    })
  })

  it("caps draws per replica while the limiter store is down", async () => {
    const broken = {
      query: async () => {
        throw new Error("connection terminated")
      },
    } as unknown as Pool
    const limiters = createLimiters(new PgRateLimitStore({ pool: broken, pepper: "test-pepper" }))
    const app = express()
    app.get("/draw", limiters.draw, ok)
    await withServer(app, async (base) => {
      expect(await hammer(`${base}/draw`, DRAW_REPLICA_MAX + 1)).toEqual([
        ...Array<number>(DRAW_REPLICA_MAX).fill(200),
        429,
      ])
    })
  })
})

describe("trusted proxy viewer keying", () => {
  const TOKEN = "shared-proxy-token"
  const name = (i: number) => `0x${i.toString(16).padStart(64, "0")}`

  const signApp = (token: string) => {
    const app = express()
    app.use(express.json())
    app.post("/sign", liveLimiters(pool, token).onboardingGated, ok)
    return app
  }

  const post = (
    base: string,
    headers: Record<string, string>,
    nameHash: string,
  ): Promise<Response> =>
    fetch(`${base}/sign`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ nameHash }),
    })

  // Every campaign visitor arrives on the same socket, so without this one visitor's names would
  // spend the budget for all of them.
  it("budgets each named viewer separately when the token is presented", async () => {
    await withServer(signApp(TOKEN), async (base) => {
      const asViewer = (ip: string) => ({
        "x-obsidion-proxy-token": TOKEN,
        "x-obsidion-viewer-ip": ip,
      })
      for (let i = 0; i < ONBOARDING_GATED_MAX; i++) {
        expect((await post(base, asViewer("198.51.100.1"), name(i))).status).toBe(200)
      }
      expect((await post(base, asViewer("198.51.100.1"), name(9))).status).toBe(429)
      expect((await post(base, asViewer("198.51.100.2"), name(9))).status).toBe(200)
    })
  })

  it("ignores a viewer address presented without the token, and one presented with a wrong token", async () => {
    await withServer(signApp(TOKEN), async (base) => {
      for (let i = 0; i < ONBOARDING_GATED_MAX; i++) {
        expect(
          (await post(base, { "x-obsidion-viewer-ip": `198.51.100.${i}` }, name(i))).status,
        ).toBe(200)
      }
      expect((await post(base, { "x-obsidion-viewer-ip": "198.51.100.9" }, name(9))).status).toBe(
        429,
      )
      const forged = { "x-obsidion-proxy-token": "wrong", "x-obsidion-viewer-ip": "198.51.100.9" }
      expect((await post(base, forged, name(9))).status).toBe(429)
    })
  })

  it("ignores the header entirely when no token is configured", async () => {
    await withServer(signApp(""), async (base) => {
      const asViewer = (ip: string) => ({
        "x-obsidion-proxy-token": TOKEN,
        "x-obsidion-viewer-ip": ip,
      })
      for (let i = 0; i < ONBOARDING_GATED_MAX; i++) {
        expect((await post(base, asViewer(`198.51.100.${i}`), name(i))).status).toBe(200)
      }
      expect((await post(base, asViewer("198.51.100.9"), name(9))).status).toBe(429)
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
