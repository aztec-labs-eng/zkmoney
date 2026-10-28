import { createHmac } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Pool } from "../../src/db/pool.js"
import type {
  PosthogEvent,
  PosthogForwarder,
  PosthogSendOptions,
} from "../../src/posthog/forwarder.js"
import {
  forwardPaylinkEvents,
  paylinkEventUuid,
  resolvePosthogPaylinkPepper,
} from "../../src/posthog/paylinkForward.js"

const PEPPER = "p".repeat(64)

interface Row {
  id: string
  paylink_pid: string
  stage: string
  flavor: string
  amount_bucket: string
  app_version: string | null
  ts_hour: Date
  claim_delta_s: string | null
  mature: boolean
}

const row = (patch: Partial<Row>): Row => ({
  id: "1",
  paylink_pid: "a".repeat(32),
  stage: "created",
  flavor: "direct",
  amount_bucket: "<50",
  app_version: "dev",
  ts_hour: new Date("2026-08-18T14:00:00Z"),
  claim_delta_s: null,
  mature: true,
  ...patch,
})

// A stateful stand-in for the two tables the job touches, routed by statement.
let table: Row[] = []
let cursor = "0"
let attempts = 0
let lastError: string | null = null
let lockGranted = true
/** Runs between the job's read and its cursor write, as another writer would. */
let beforeCursorWrite: (() => void) | undefined
let failCursorWrite = false

const query = vi.fn(async (sql: string, params: unknown[] = []) => {
  if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: lockGranted }] }
  if (sql.includes("pg_advisory_unlock")) return { rows: [{ pg_advisory_unlock: true }] }
  if (sql.includes("SELECT last_forwarded_id")) return { rows: [{ last_forwarded_id: cursor }] }
  if (sql.includes("FROM paylink_events e")) {
    const [after, limit] = params as [string, number]
    return {
      rows: table.filter((r) => BigInt(r.id) > BigInt(after)).slice(0, limit),
    }
  }
  if (sql.includes("SET attempts = attempts + 1")) {
    if (params[1] !== cursor) return { rows: [], rowCount: 0 }
    attempts++
    lastError = params[0] as string
    return { rows: [{ attempts }], rowCount: 1 }
  }
  if (sql.includes("SET last_forwarded_id")) {
    beforeCursorWrite?.()
    if (failCursorWrite) throw Object.assign(new Error("gone"), { code: "57P01" })
    if (params[1] !== cursor) return { rows: [], rowCount: 0 }
    cursor = String(params[0])
    attempts = 0
    lastError = null
    return { rows: [], rowCount: 1 }
  }
  throw new Error(`unexpected statement: ${sql}`)
})
const release = vi.fn()
const pool = { connect: async () => ({ query, release }) } as unknown as Pool

/** Every post the job made, acknowledged or not. */
const posts: { events: PosthogEvent[]; options?: PosthogSendOptions }[] = []
let acks: boolean[] = []
const posthog = {
  environment: "staging",
  sendAcknowledged: async (events: PosthogEvent[], options?: PosthogSendOptions) => {
    posts.push({ events, options })
    return acks.shift() ?? true
  },
  capture: () => {
    throw new Error("the paylink copy never goes through the best-effort queue")
  },
} as unknown as PosthogForwarder

const errors = vi.spyOn(console, "error").mockImplementation(() => {})
const logged = () => errors.mock.calls.map((c) => String(c[0]))

beforeEach(() => {
  table = []
  cursor = "0"
  attempts = 0
  lastError = null
  lockGranted = true
  beforeCursorWrite = undefined
  failCursorWrite = false
  posts.length = 0
  acks = []
  query.mockClear()
  release.mockClear()
  errors.mockClear()
})

afterEach(() => {
  // The advisory lock is session-scoped: every run that took it gives it back.
  const took = query.mock.calls.some((c) => (c[0] as string).includes("pg_try_advisory_lock"))
  const gave = query.mock.calls.some((c) => (c[0] as string).includes("pg_advisory_unlock"))
  if (took && lockGranted) expect(gave).toBe(true)
})

describe("resolvePosthogPaylinkPepper", () => {
  it("is null when unset (paylink copy off) and rejects weak values", () => {
    expect(resolvePosthogPaylinkPepper({} as NodeJS.ProcessEnv)).toBeNull()
    expect(() =>
      resolvePosthogPaylinkPepper({ POSTHOG_PAYLINK_PEPPER: "short" } as NodeJS.ProcessEnv),
    ).toThrow()
    expect(resolvePosthogPaylinkPepper({ POSTHOG_PAYLINK_PEPPER: PEPPER } as NodeJS.ProcessEnv)).toBe(
      PEPPER,
    )
  })
})

describe("paylinkEventUuid", () => {
  it("is a stable v4-shaped uuid per row that hides the row id", () => {
    const uuid = paylinkEventUuid(PEPPER, "42")
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(paylinkEventUuid(PEPPER, 42)).toBe(uuid)
    expect(paylinkEventUuid(PEPPER, "43")).not.toBe(uuid)
    expect(paylinkEventUuid("q".repeat(64), "42")).not.toBe(uuid)
  })
})

describe("forwardPaylinkEvents", () => {
  it("ships a strictly weaker copy: re-peppered id, day-truncated timestamp, no raw pid", async () => {
    table = [row({})]
    const count = await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(count).toBe(1)
    const [{ events, options }] = posts
    // Every paylink row is at least a day old: PostHog's historical path.
    expect(options).toEqual({ historical: true })
    const [event] = events
    expect(event.event).toBe("paylink_funnel")
    expect(event.uuid).toBe(paylinkEventUuid(PEPPER, "1"))
    // The PostHog id is the second HMAC — never the stored pid, and deterministic for the funnel join.
    expect(event.distinctId).toBe(
      createHmac("sha256", PEPPER).update("a".repeat(32)).digest("hex").slice(0, 32),
    )
    // Hour 14:00 truncates to the day.
    expect(event.timestamp).toBe("2026-08-18T00:00:00.000Z")
    expect(event.properties).toEqual({
      stage: "created",
      flavor: "direct",
      amount_bucket: "<50",
      app_version: "dev",
    })
    expect(JSON.stringify(event)).not.toContain("a".repeat(32))
    expect(cursor).toBe("1")
    expect(release).toHaveBeenCalledOnce()
  })

  it("exports an open or a claim whose amount is unknown as exactly that", async () => {
    table = [
      row({ id: "1", stage: "link_opened", amount_bucket: "unknown" }),
      row({ id: "2", stage: "claimed", amount_bucket: "unknown", claim_delta_s: "7200" }),
    ]
    await forwardPaylinkEvents(pool, posthog, PEPPER)
    expect(posts[0].events.map((e) => e.properties?.amount_bucket)).toEqual(["unknown", "unknown"])
  })

  it("buckets time-to-claim server-side for claimed rows", async () => {
    table = [
      row({ id: "2", stage: "claimed", claim_delta_s: "3600" }),
      row({ id: "3", stage: "claimed", claim_delta_s: "90000" }),
      row({ id: "4", stage: "claimed", claim_delta_s: "-3600" }),
      row({ id: "5", stage: "claimed", claim_delta_s: null }), // orphan claim: no bucket
    ]
    await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(posts[0].events.map((e) => e.properties?.time_to_claim)).toEqual([
      "<1d",
      "<1w",
      "out_of_order",
      undefined,
    ])
  })

  it("keeps the cursor on a refused batch and resends it, same identities, on the next run", async () => {
    table = [row({ id: "1" }), row({ id: "2", stage: "claimed" })]
    acks = [false, false]

    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(0)
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(0)
    expect(cursor).toBe("0")
    expect(attempts).toBe(2)
    expect(lastError).toBe("not_acknowledged")
    const blocked = logged().filter((l) => l.includes("posthog.paylink.batch_blocked"))
    expect(blocked).toHaveLength(2)
    expect(JSON.parse(blocked[1])).toMatchObject({ rows: 2, attempts: 2, environment: "staging" })
    // Counts only: no row content reaches the logs.
    expect(logged().join("\n")).not.toContain("a".repeat(32))

    // PostHog recovers: the same rows go out under the same uuids, and the cursor moves past them.
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(2)
    expect(posts).toHaveLength(3)
    const identities = posts.map((p) => p.events.map((e) => e.uuid))
    expect(identities[2]).toEqual(identities[0])
    expect(cursor).toBe("2")
    expect(attempts).toBe(0)
    expect(lastError).toBeNull()
  })

  it("resends an acknowledged batch whose cursor write failed under the same uuids", async () => {
    table = [row({ id: "1" })]
    failCursorWrite = true
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(0)
    expect(cursor).toBe("0")
    expect(logged()).toContain("[posthog-paylink] forward failed:")

    failCursorWrite = false
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(1)
    // PostHog deduplicates the second copy: uuid, event, timestamp and distinct id all match.
    const [first, second] = posts.map((p) => p.events[0])
    expect(second).toEqual(first)
    expect(cursor).toBe("1")
  })

  it("stops at the first immature row — a young row is waited for, never skipped past", async () => {
    table = [row({ id: "7" }), row({ id: "8", mature: false }), row({ id: "9" })]
    const count = await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(count).toBe(1)
    expect(posts[0].events).toHaveLength(1)
    expect(cursor).toBe("7")
  })

  it("sends nothing when the whole prefix is immature", async () => {
    table = [row({ id: "7", mature: false }), row({ id: "8" })]
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(0)
    expect(posts).toHaveLength(0)
    expect(cursor).toBe("0")
  })

  it("drains a backlog in bounded posts in one run", async () => {
    table = Array.from({ length: 501 }, (_, i) => row({ id: String(i + 1) }))
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(501)
    expect(posts.map((p) => p.events.length)).toEqual([500, 1])
    expect(cursor).toBe("501")
  })

  it("stops when another writer moved the cursor, leaving it where that writer put it", async () => {
    table = [row({ id: "1" }), row({ id: "2" })]
    beforeCursorWrite = () => {
      cursor = "1"
    }
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(0)
    expect(cursor).toBe("1")
    expect(logged().some((l) => l.includes("posthog.paylink.cursor_stale"))).toBe(true)
  })

  it("exports only allowlisted app_version values — hex shapes (SHA or address) never leave", async () => {
    table = [
      row({ id: "1", app_version: "f".repeat(40) }), // shape-indistinguishable from an address
      row({ id: "2", app_version: "12345678901234567890" }), // digit blob
      row({ id: "3", app_version: "1" }), // the paylink-web beacon's declared version
    ]
    await forwardPaylinkEvents(pool, posthog, PEPPER)

    const [a, b, c] = posts[0].events
    expect(a.properties).not.toHaveProperty("app_version")
    expect(b.properties).not.toHaveProperty("app_version")
    expect(c.properties?.app_version).toBe("1")
  })

  it("yields to the replica holding the advisory lock", async () => {
    lockGranted = false
    table = [row({})]
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(0)
    expect(posts).toHaveLength(0)
    expect(release).toHaveBeenCalledOnce()
  })

  it("swallows query failures — the next tick retries from the same cursor", async () => {
    table = [row({})]
    query.mockImplementationOnce(async () => ({ rows: [{ locked: true }] }))
    query.mockRejectedValueOnce(Object.assign(new Error("down"), { code: "57P01" }))
    await expect(forwardPaylinkEvents(pool, posthog, PEPPER)).resolves.toBe(0)
    expect(posts).toHaveLength(0)
    expect(cursor).toBe("0")
    expect(release).toHaveBeenCalledOnce()
  })
})
