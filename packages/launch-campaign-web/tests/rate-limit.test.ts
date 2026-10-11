import { DatabaseSync } from "node:sqlite"
import type { Context } from "hono"
import { describe, expect, it } from "vitest"
import { EDGE_VIEWER_IP_HEADER } from "../lib/originTrust"
import type { Db } from "../src/api/db"
import { migrate } from "../src/api/migrate"
import { createRateLimiter } from "../src/api/rateLimit"
import { createTestBackend, type TestBackend } from "./helpers"

const RULE = { limit: 3, windowMs: 60_000 }

async function counterDb(): Promise<Db> {
  const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
  await migrate(db)
  return db
}

/** Drives the middleware without a server, answering the status a request would have got. */
async function runner(address: string | null, now: () => number, db?: Db) {
  const limiter = createRateLimiter(db ?? (await counterDb()), "test-pepper", () => address, now)
  return async (bucket = "bucket"): Promise<number> => {
    try {
      await limiter.limit(bucket, RULE)({ header: () => {} } as unknown as Context, async () => {})
      return 200
    } catch (err) {
      return (err as { status: number }).status
    }
  }
}

describe("createRateLimiter", () => {
  it("allows the rule's quota then rejects with 429", async () => {
    const call = await runner("203.0.113.5", () => 1_000)
    expect([await call(), await call(), await call()]).toEqual([200, 200, 200])
    expect(await call()).toBe(429)
  })

  it("starts a fresh window once the old one expires", async () => {
    let now = 1_000
    const call = await runner("203.0.113.5", () => now)
    await call()
    await call()
    await call()
    expect(await call()).toBe(429)
    now += RULE.windowMs
    expect(await call()).toBe(200)
  })

  it("counts each bucket separately", async () => {
    const call = await runner("203.0.113.5", () => 1_000)
    expect([await call("a"), await call("a"), await call("a")]).toEqual([200, 200, 200])
    expect(await call("a")).toBe(429)
    expect(await call("b")).toBe(200)
  })

  it("shares one budget across separate limiter instances on the same store", async () => {
    const db = await counterDb()
    const one = await runner("203.0.113.5", () => 1_000, db)
    const two = await runner("203.0.113.5", () => 1_000, db)
    expect([await one(), await two(), await one()]).toEqual([200, 200, 200])
    expect(await two()).toBe(429)
  })

  it("charges every address in one IPv6 /64 against one budget", async () => {
    const db = await counterDb()
    const rotating = await Promise.all(
      ["2806:269:3486:2cb::1", "2806:269:3486:2cb::2", "2806:269:3486:2cb:55:f9d4:15d4:4167"].map(
        (address) => runner(address, () => 1_000, db),
      ),
    )
    for (const call of rotating) expect(await call()).toBe(200)
    expect(await (await runner("2806:269:3486:2cb::4", () => 1_000, db))()).toBe(429)
    expect(await (await runner("2806:269:3486:2cc::1", () => 1_000, db))()).toBe(200)
  })

  it("charges an IPv4-mapped address as the IPv4 it carries", async () => {
    const db = await counterDb()
    const plain = await runner("203.0.113.5", () => 1_000, db)
    const mapped = await runner("::ffff:203.0.113.5", () => 1_000, db)
    expect([await plain(), await mapped(), await plain()]).toEqual([200, 200, 200])
    expect(await mapped()).toBe(429)
  })

  it("never limits a request with no client address", async () => {
    const call = await runner(null, () => 1_000)
    for (let i = 0; i < RULE.limit * 3; i++) expect(await call()).toBe(200)
  })
})

const PUSH_LIMIT = 30

async function get(backend: TestBackend, path: string, ip?: string): Promise<Response> {
  return backend.handler(
    new Request(`${backend.baseURL}${path}`, {
      headers: ip ? { "x-forwarded-for": ip } : {},
    }),
  )
}

describe("rate-limited routes", () => {
  it("cuts off a flood from one address and answers Retry-After", async () => {
    const backend = await createTestBackend()
    for (let i = 0; i < PUSH_LIMIT; i++) {
      expect((await get(backend, "/api/push/public-key", "203.0.113.5")).status).toBe(404)
    }
    const limited = await get(backend, "/api/push/public-key", "203.0.113.5")
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0)
    expect(await limited.json()).toEqual({ statusCode: 429, statusMessage: "Too Many Requests" })
  })

  // A route that answers normally: the app renders an HTTPException's own Response, which carries
  // its own headers, so a 404 or 401 does not show these.
  it("reports the standard RateLimit headers alongside a normal answer", async () => {
    const backend = await createTestBackend()
    const first = await get(backend, "/api/eligibility/root", "203.0.113.5")
    expect(first.status).toBe(200)
    expect(first.headers.get("RateLimit-Limit")).toBe("20")
    expect(first.headers.get("RateLimit-Remaining")).toBe("19")
    expect(Number(first.headers.get("RateLimit-Reset"))).toBeGreaterThan(0)
  })

  it("keeps a second address on its own budget", async () => {
    const backend = await createTestBackend()
    for (let i = 0; i <= PUSH_LIMIT; i++) await get(backend, "/api/push/public-key", "203.0.113.5")
    expect((await get(backend, "/api/push/public-key", "198.51.100.7")).status).toBe(404)
  })

  it("cuts off a flood that rotates through one IPv6 /64", async () => {
    const backend = await createTestBackend()
    for (let i = 1; i <= PUSH_LIMIT; i++) {
      expect((await get(backend, "/api/push/public-key", `2806:269:3486:2cb::${i}`)).status).toBe(
        404,
      )
    }
    expect((await get(backend, "/api/push/public-key", "2806:269:3486:2cb::ffff")).status).toBe(429)
  })

  it("leaves an addressless caller unlimited", async () => {
    const backend = await createTestBackend()
    for (let i = 0; i <= PUSH_LIMIT; i++) {
      expect((await get(backend, "/api/push/public-key")).status).toBe(404)
    }
  })
})

describe("stored keys", () => {
  it("keeps the client address out of the table", async () => {
    const db = await counterDb()
    const call = await runner("203.0.113.5", () => 1_000, db)
    await call()
    const rows = (db as { kind: "sqlite"; database: DatabaseSync }).database
      .prepare('select "key_hash" from "rate_limit_counters"')
      .all() as { key_hash: string }[]
    expect(rows).toHaveLength(1)
    expect(rows[0].key_hash).not.toContain("203.0.113.5")
    expect(rows[0].key_hash).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe("origin trust", () => {
  const STAMP = "edge-secret"

  /** RateLimit-Limit only appears once an address resolved, so its presence is the tell for
   * whether the forwarded header was believed. */
  async function limitHeader(originSecret: string, headers: Record<string, string>) {
    const backend = await createTestBackend("http://localhost:3000", { campaign: { originSecret } })
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/eligibility/root`, { headers }),
    )
    return res.headers.get("RateLimit-Limit")
  }

  it("believes a forwarded address that carries the edge stamp", async () => {
    expect(
      await limitHeader(STAMP, {
        "x-forwarded-for": "203.0.113.5",
        "x-campaign-origin-verify": STAMP,
      }),
    ).toBe("20")
  })

  it("rejects direct origin requests before DB counters, even on routes without a limiter", async () => {
    const backend = await createTestBackend("http://localhost:3000", {
      campaign: { originSecret: STAMP },
    })
    for (const path of [
      "/api/eligibility/root",
      "/api/eligibility/claims",
      "/api/registration/account",
      "/api/push/receipts",
      "/invite/bcdfghj",
      "/unknown",
    ]) {
      for (const stamp of [undefined, "wrong"]) {
        const headers: Record<string, string> = { "x-real-ip": "203.0.113.5" }
        if (stamp) headers["x-campaign-origin-verify"] = stamp
        const res = await backend.handler(new Request(`${backend.baseURL}${path}`, { headers }))
        expect(res.status).toBe(403)
        expect(res.headers.get("RateLimit-Limit")).toBeNull()
      }
    }
    expect(
      backend.db.database.prepare('select count(*) as total from "rate_limit_counters"').get()
        ?.total,
    ).toBe(0)
  })

  it("accepts the previous stamp and preserves the viewer's rate budget across rotation", async () => {
    const backend = await createTestBackend("http://localhost:3000", {
      campaign: { originSecret: STAMP, originSecretPrevious: "previous" },
    })
    const remaining = []
    for (const stamp of ["previous", STAMP]) {
      const res = await backend.handler(
        new Request(`${backend.baseURL}/api/eligibility/root`, {
          headers: { "x-campaign-origin-verify": stamp, [EDGE_VIEWER_IP_HEADER]: "203.0.113.5" },
        }),
      )
      expect(res.status).toBe(200)
      remaining.push(res.headers.get("RateLimit-Remaining"))
    }
    expect(remaining).toEqual(["19", "18"])
  })

  it("reads forwarded addresses on their own when no secret is configured", async () => {
    expect(await limitHeader("", { "x-real-ip": "203.0.113.5" })).toBe("20")
  })

  /** RateLimit-Remaining falls once per hit on one address, so two requests sharing a value is the
   * tell for which header keyed them. */
  async function remaining(requests: Record<string, string>[]) {
    const backend = await createTestBackend("http://localhost:3000", {
      campaign: { originSecret: STAMP },
    })
    const seen: (string | null)[] = []
    for (const headers of requests) {
      const res = await backend.handler(
        new Request(`${backend.baseURL}/api/eligibility/root`, {
          headers: { "x-campaign-origin-verify": STAMP, ...headers },
        }),
      )
      seen.push(res.headers.get("RateLimit-Remaining"))
    }
    return seen
  }

  it("keys on the CloudFront function's viewer address, not the appendable x-forwarded-for", async () => {
    expect(
      await remaining([
        { [EDGE_VIEWER_IP_HEADER]: "203.0.113.5", "x-forwarded-for": "198.51.100.1, 203.0.113.5" },
        { [EDGE_VIEWER_IP_HEADER]: "203.0.113.5", "x-forwarded-for": "198.51.100.2, 203.0.113.5" },
        { [EDGE_VIEWER_IP_HEADER]: "203.0.113.6", "x-forwarded-for": "198.51.100.1, 203.0.113.6" },
      ]),
    ).toEqual(["19", "18", "19"])
  })

  it("keeps Vercel's x-real-ip ahead of the edge viewer address", async () => {
    expect(
      await remaining([
        { "x-real-ip": "203.0.113.5", [EDGE_VIEWER_IP_HEADER]: "198.51.100.1" },
        { "x-real-ip": "203.0.113.5", [EDGE_VIEWER_IP_HEADER]: "198.51.100.2" },
      ]),
    ).toEqual(["19", "18"])
  })
})
