import { createHmac } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { Pool } from "../src/db/pool.js"
import type { PosthogEvent, PosthogForwarder } from "../src/posthog/forwarder.js"
import { forwardPaylinkEvents, resolvePosthogPaylinkPepper } from "../src/posthog/paylinkForward.js"

const PEPPER = "p".repeat(64)

const row = (patch: Partial<Record<string, unknown>>) => ({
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

const captured: PosthogEvent[] = []
let room = 1_000_000
let admissionBudget = Number.POSITIVE_INFINITY
const posthogFlush = vi.fn(async () => {})
const posthog = {
  tryCapture: (e: PosthogEvent) => {
    if (admissionBudget <= 0) return false
    admissionBudget--
    captured.push(e)
    return true
  },
  available: () => room,
  flush: posthogFlush,
} as unknown as PosthogForwarder

// The job runs inside one client transaction: BEGIN → advisory lock → batched SELECT/UPDATE →
// COMMIT. Route the stub by statement; each data SELECT consumes the next declared batch.
let dataBatches: unknown[][] = []
let lockGranted = true
const query = vi.fn(async (sql: string, _params?: unknown[]) => {
  if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ locked: lockGranted }] }
  if (sql.includes("FROM paylink_events e")) return { rows: dataBatches.shift() ?? [] }
  return { rows: [] }
})
const release = vi.fn()
const pool = { connect: async () => ({ query, release }) } as unknown as Pool

const cursorUpdates = () =>
  query.mock.calls.filter((c) => (c[0] as string).includes("UPDATE posthog_paylink_cursor"))

beforeEach(() => {
  captured.length = 0
  dataBatches = []
  lockGranted = true
  room = 1_000_000
  admissionBudget = Number.POSITIVE_INFINITY
  posthogFlush.mockClear()
  query.mockClear()
  release.mockClear()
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

describe("forwardPaylinkEvents", () => {
  it("ships a strictly weaker copy: re-peppered id, day-truncated timestamp, no raw pid", async () => {
    dataBatches = [[row({})]]
    const count = await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(count).toBe(1)
    const [event] = captured
    expect(event.event).toBe("paylink_funnel")
    // The PostHog id is the second HMAC — never the stored pid, and deterministic for the funnel join.
    expect(event.distinctId).toBe(
      createHmac("sha256", PEPPER).update("a".repeat(32)).digest("hex").slice(0, 32),
    )
    expect(event.distinctId).not.toBe("a".repeat(32))
    // Hour 14:00 truncates to the day.
    expect(event.timestamp).toBe("2026-08-18T00:00:00.000Z")
    expect(event.properties).toEqual({
      stage: "created",
      flavor: "direct",
      amount_bucket: "<50",
      app_version: "dev",
    })
    expect(JSON.stringify(event)).not.toContain("a".repeat(32))
    expect(release).toHaveBeenCalledOnce()
  })

  it("buckets time-to-claim server-side for claimed rows", async () => {
    dataBatches = [[
      row({ id: "2", stage: "claimed", claim_delta_s: "3600" }),
      row({ id: "3", stage: "claimed", claim_delta_s: "90000" }),
      row({ id: "4", stage: "claimed", claim_delta_s: "-3600" }),
      row({ id: "5", stage: "claimed", claim_delta_s: null }), // orphan claim: no bucket
    ]]
    await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(captured.map((e) => e.properties?.time_to_claim)).toEqual([
      "<1d",
      "<1w",
      "out_of_order",
      undefined,
    ])
  })

  it("advances the cursor monotonically to the last shipped row", async () => {
    dataBatches = [[row({ id: "7" }), row({ id: "9" })]]
    await forwardPaylinkEvents(pool, posthog, PEPPER)

    const updates = cursorUpdates()
    expect(updates).toHaveLength(1)
    expect(updates[0][0]).toContain("GREATEST(last_forwarded_id, $1)")
    expect(updates[0][1]).toEqual(["9"])
  })

  it("stops at the first immature row — a young row is waited for, never skipped past", async () => {
    dataBatches = [[row({ id: "7" }), row({ id: "8", mature: false }), row({ id: "9" })]]
    const count = await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(count).toBe(1)
    expect(cursorUpdates()[0][1]).toEqual(["7"])
  })

  it("does nothing when the whole prefix is immature", async () => {
    dataBatches = [[row({ id: "7", mature: false }), row({ id: "8" })]]
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(0)
    expect(cursorUpdates()).toHaveLength(0)
  })

  it("drains a backlog across batches in one run, stopping on the short batch", async () => {
    const full = Array.from({ length: 500 }, (_, i) => row({ id: String(i + 1) }))
    dataBatches = [full, [row({ id: "501" })]]
    const count = await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(count).toBe(501)
    const updates = cursorUpdates()
    expect(updates).toHaveLength(2)
    expect(updates[0][1]).toEqual(["500"])
    expect(updates[1][1]).toEqual(["501"])
  })

  it("sizes batches to the forwarder's free room so the shared queue never evicts", async () => {
    room = 2
    dataBatches = [[row({ id: "1" }), row({ id: "2" })]]
    const count = await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(count).toBe(2)
    expect(posthogFlush).toHaveBeenCalled()
    const selects = query.mock.calls.filter((c) => (c[0] as string).includes("FROM paylink_events e"))
    for (const c of selects) expect(c[1]).toEqual([2])
    expect(cursorUpdates()[0][1]).toEqual(["2"])
  })

  it("advances the cursor only over the admitted contiguous prefix when the queue refuses", async () => {
    admissionBudget = 1
    dataBatches = [[row({ id: "1" }), row({ id: "2" }), row({ id: "3" })]]
    const count = await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(count).toBe(1)
    expect(cursorUpdates()[0][1]).toEqual(["1"])
  })

  it("exports only allowlisted app_version values — hex shapes (SHA or address) never leave", async () => {
    dataBatches = [[
      row({ id: "1", app_version: "f".repeat(40) }), // shape-indistinguishable from an address
      row({ id: "2", app_version: "12345678901234567890" }), // digit blob
      row({ id: "3", app_version: "1" }), // the paylink-web beacon's declared version
    ]]
    await forwardPaylinkEvents(pool, posthog, PEPPER)

    expect(captured[0].properties).not.toHaveProperty("app_version")
    expect(captured[1].properties).not.toHaveProperty("app_version")
    expect(captured[2].properties?.app_version).toBe("1")
  })

  it("yields to the replica holding the advisory lock", async () => {
    lockGranted = false
    dataBatches = [[row({})]]
    expect(await forwardPaylinkEvents(pool, posthog, PEPPER)).toBe(0)
    expect(captured).toHaveLength(0)
    expect(release).toHaveBeenCalledOnce()
  })

  it("swallows query failures — the next tick retries from the same cursor", async () => {
    query.mockRejectedValueOnce(Object.assign(new Error("down"), { code: "57P01" }))
    await expect(forwardPaylinkEvents(pool, posthog, PEPPER)).resolves.toBe(0)
    expect(captured).toHaveLength(0)
    expect(release).toHaveBeenCalledOnce()
  })
})
