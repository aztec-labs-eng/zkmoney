import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { createPool } from "../../src/db/pool.js"
import { PgRateLimitStore } from "../../src/gating/PgRateLimitStore.js"

const PEPPER = "test-pepper-0123456789abcdef"
const NS = "onboarding-gated"
const WINDOW_MS = 15 * 60 * 1000
const IP = "203.0.113.10"

const pool = createPool()
const store = new PgRateLimitStore({ pool, pepper: PEPPER })

/** Age a row by rewriting expires_at — the store reads DB time, so timers cannot move it. */
async function expire(namespace = NS) {
  await pool.query(
    `UPDATE rate_limit_counters SET expires_at = now() - interval '1 second' WHERE namespace = $1`,
    [namespace],
  )
}

async function rowCount(): Promise<number> {
  const r = await pool.query(`SELECT COUNT(*)::int AS n FROM rate_limit_counters`)
  return (r.rows[0] as { n: number }).n
}

beforeEach(async () => {
  await pool.query("TRUNCATE rate_limit_counters")
})

afterAll(async () => {
  await store.shutdown()
  await pool.end()
})

describe("PgRateLimitStore — counting", () => {
  it("counts up within a window and reports a future reset", async () => {
    const limiter = store.namespaced(NS, WINDOW_MS)

    const first = await limiter.increment(IP)
    expect(first.totalHits).toBe(1)
    expect(first.resetTime!.getTime()).toBeGreaterThan(Date.now())

    expect((await limiter.increment(IP)).totalHits).toBe(2)
    expect((await limiter.increment(IP)).totalHits).toBe(3)
  })

  it("restarts the count once the window lapses", async () => {
    const limiter = store.namespaced(NS, WINDOW_MS)
    await limiter.increment(IP)
    await limiter.increment(IP)
    await expire()

    expect((await limiter.increment(IP)).totalHits).toBe(1)
  })

  it("decrements and resets", async () => {
    const limiter = store.namespaced(NS, WINDOW_MS)
    await limiter.increment(IP)
    await limiter.increment(IP)

    await limiter.decrement(IP)
    expect((await limiter.increment(IP)).totalHits).toBe(2)

    await limiter.resetKey(IP)
    expect((await limiter.increment(IP)).totalHits).toBe(1)
  })

  it("shares one count across independently constructed stores", async () => {
    // The property the whole change exists for: a second replica must continue the same count,
    // which an in-process store cannot do.
    const replicaA = new PgRateLimitStore({ pool, pepper: PEPPER }).namespaced(NS, WINDOW_MS)
    const replicaB = new PgRateLimitStore({ pool, pepper: PEPPER }).namespaced(NS, WINDOW_MS)

    await replicaA.increment(IP)
    await replicaA.increment(IP)
    expect((await replicaB.increment(IP)).totalHits).toBe(3)
  })
})

describe("PgRateLimitStore — client identifiers are not recoverable", () => {
  it("stores no trace of the raw key", async () => {
    await store.namespaced(NS, WINDOW_MS).increment(IP)

    const { rows } = await pool.query(
      `SELECT namespace, encode(key_hash, 'hex') AS hex FROM rate_limit_counters`,
    )
    const dump = JSON.stringify(rows)
    expect(dump).not.toContain(IP)
    // Not merely absent as a string — the digest must not be the address in another encoding.
    expect(dump).not.toContain(Buffer.from(IP).toString("hex"))
  })

  it("keys the digest on the pepper, so a leaked table is useless without it", async () => {
    const other = new PgRateLimitStore({ pool, pepper: "a-different-pepper" })
    await store.namespaced(NS, WINDOW_MS).increment(IP)
    await other.namespaced(NS, WINDOW_MS).increment(IP)

    // Same client, same namespace, different pepper — two rows, not one.
    expect(await rowCount()).toBe(2)
  })

  it("refuses to construct without a pepper rather than hashing unkeyed", async () => {
    expect(() => new PgRateLimitStore({ pool, pepper: "" })).toThrow(/ACCOUNT_RATE_LIMIT_PEPPER/)
  })

  it("exposes a distinct prefix per namespace, which the library will not enforce", async () => {
    // express-rate-limit only console.errors its reuse/double-count validation, so a missing or
    // duplicated prefix would ship silently. Assert it here instead.
    const a = store.namespaced("subject", WINDOW_MS)
    const b = store.namespaced(NS, WINDOW_MS)
    expect(a.prefix).toBe("subject:")
    expect(b.prefix).toBe(`${NS}:`)
    expect(a).not.toBe(b)
  })
})

describe("PgRateLimitStore — claims", () => {
  const NAMES = "onboarding-name-ip"
  const key = `${IP}|0x${"ab".repeat(32)}`

  it("gives the key to exactly one caller, and to no one else while the window holds", async () => {
    expect(await store.claim(NAMES, key, WINDOW_MS)).toBe(true)
    expect(await store.claim(NAMES, key, WINDOW_MS)).toBe(false)
  })

  // Concurrent submissions of one name must not each come away believing they were first — that is
  // what would let a single budget slot be spent twice.
  it("settles a race to one winner", async () => {
    const races = await Promise.all(
      Array.from({ length: 8 }, () => store.claim(NAMES, key, WINDOW_MS)),
    )
    expect(races.filter(Boolean)).toHaveLength(1)
  })

  it("hands a lapsed claim back out on a fresh window", async () => {
    expect(await store.claim(NAMES, key, WINDOW_MS)).toBe(true)
    await expire(NAMES)
    expect(await store.claim(NAMES, key, WINDOW_MS)).toBe(true)
    // The retaken claim carries a live window, so it holds again rather than being free forever.
    expect(await store.claim(NAMES, key, WINDOW_MS)).toBe(false)
  })

  const once = (name: string, max: number) =>
    store.chargeOnce(
      { namespace: NS, key: IP, max, windowMs: WINDOW_MS },
      { namespace: NAMES, key: `${IP}|${name}` },
    )

  it("charges a claim once, and keeps no trace of one the budget refuses", async () => {
    expect(await once("a", 1)).toEqual({ admitted: true })
    expect(await once("a", 1)).toEqual({ admitted: true })
    expect(await once("b", 1)).toMatchObject({ admitted: false })
    // The claim on "a" and the budget's counter; "b"'s claim and count were rolled back.
    expect(await rowCount()).toBe(2)
    expect(await once("b", 1)).toMatchObject({ admitted: false })
  })

  // A refused claim must never be visible to a concurrent copy, which would read it as paid.
  it("settles concurrent copies of a claim to one charge, and refuses every copy past the budget", async () => {
    const copies = (name: string) => Promise.all(Array.from({ length: 8 }, () => once(name, 2)))
    expect((await copies("a")).every((c) => c.admitted)).toBe(true)
    expect(await once("b", 2)).toEqual({ admitted: true })
    expect((await copies("c")).some((c) => c.admitted)).toBe(false)
  })

  it("keeps claims out of the counting namespaces", async () => {
    await store.claim(NAMES, key, WINDOW_MS)
    expect((await store.namespaced(NS, WINDOW_MS).increment(key)).totalHits).toBe(1)
  })
})

describe("PgRateLimitStore — retention", () => {
  it("deletes lapsed rows and leaves live ones", async () => {
    const limiter = store.namespaced(NS, WINDOW_MS)
    await limiter.increment("198.51.100.1")
    await limiter.increment("198.51.100.2")
    await expire()
    await store.namespaced("open:attest", WINDOW_MS).increment("198.51.100.3")

    expect(await store.cleanupExpired()).toBe(2)
    expect(await rowCount()).toBe(1)
  })

  it("caps how much one sweep deletes, so cost cannot grow with the backlog", async () => {
    const limiter = store.namespaced(NS, WINDOW_MS)
    for (let i = 0; i < 5; i++) await limiter.increment(`198.51.100.${i}`)
    await expire()

    expect(await store.cleanupExpired(2)).toBe(2)
    expect(await rowCount()).toBe(3)
  })
})
