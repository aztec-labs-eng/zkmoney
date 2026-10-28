import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import { createHmac } from "node:crypto"
import express from "express"

import { createPaylinkEventsRouter } from "../../src/routes/paylinkEvents.js"
import { resolveAnalyticsPepper, resolvePepperVersion } from "../../src/analyticsPepper.js"
import type { Pool } from "../../src/db/pool.js"

// 32+ chars: the boot gate rejects a low-entropy pepper, so the fixture must be realistic.
const PEPPER = "test-pepper-0123456789abcdef0123456789"
process.env.ANALYTICS_PEPPER = PEPPER
delete process.env.ANALYTICS_PEPPER_VERSION

// Route-level coverage without a live Postgres: a stub pool captures the INSERT.
const query = vi.fn(async () => ({ rows: [] }))
const pool = { query } as unknown as Pool

const app = express()
app.use(express.json({ limit: "16kb" }))
app.use("/paylink-events", createPaylinkEventsRouter(pool, PEPPER))

let server: Server
let baseUrl: string

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

beforeEach(() => {
  query.mockClear()
})

const ph = "a".repeat(64)
const valid = { paylink_ph: ph, stage: "created", flavor: "direct", amount_bucket: "<50" }

const post = (body: unknown) =>
  fetch(`${baseUrl}/paylink-events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

describe("POST /paylink-events", () => {
  // Deployed builds bake VITE_APP_VERSION=${{ github.sha }} — a 40-char SHA, not a semver.
  // A cap below that silently 400s every real event, since the client never reads the status.
  it("accepts the 40-char commit SHA deployed builds actually send", async () => {
    const res = await post({ ...valid, app_version: "0".repeat(40) })
    expect(res.status).toBe(204)
    const [, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(params[4]).toBe("0".repeat(40))
  })

  it("accepts a valid event with 204 and inserts the peppered pid", async () => {
    const res = await post({ ...valid, app_version: "1.2.3" })
    expect(res.status).toBe(204)
    expect(query).toHaveBeenCalledOnce()
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain("INSERT INTO paylink_events")
    const pid = params[0] as string
    expect(pid).toMatch(/^[0-9a-f]{32}$/)
    expect(pid).not.toBe(ph)
    expect(pid).toBe(createHmac("sha256", PEPPER).update(ph).digest("hex").slice(0, 32))
    expect(params).toEqual([pid, "created", "direct", "<50", "1.2.3", 1])
  })

  it("accepts the link_opened stage (claim-funnel top)", async () => {
    const res = await post({ ...valid, stage: "link_opened" })
    expect(res.status).toBe(204)
    const [, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(params[1]).toBe("link_opened")
  })

  it("accepts an unknown amount — every open, and a claim or refund whose amount was unreadable", async () => {
    for (const stage of ["link_opened", "claimed", "refunded"]) {
      query.mockClear()
      const res = await post({ ...valid, stage, amount_bucket: "unknown", app_version: "dev" })
      expect(res.status, stage).toBe(204)
      const [, params] = query.mock.calls[0] as unknown as [string, unknown[]]
      expect(params.slice(1, 4)).toEqual([stage, "direct", "unknown"])
    }
  })

  it("gives the same pid for the same ph, append-only (no ON CONFLICT)", async () => {
    await post(valid)
    await post(valid)
    expect(query).toHaveBeenCalledTimes(2)
    const [sql1, params1] = query.mock.calls[0] as unknown as [string, unknown[]]
    const [, params2] = query.mock.calls[1] as unknown as [string, unknown[]]
    expect(params1[0]).toBe(params2[0])
    expect(sql1.toUpperCase()).not.toContain("ON CONFLICT")
  })

  it("stores distinct pids for distinct hashes", async () => {
    await post(valid)
    await post({ ...valid, paylink_ph: "b".repeat(64) })
    const [, params1] = query.mock.calls[0] as unknown as [string, unknown[]]
    const [, params2] = query.mock.calls[1] as unknown as [string, unknown[]]
    expect(params1[0]).not.toBe(params2[0])
  })

  it("truncates time server-side and sends no client timestamp", async () => {
    await post(valid)
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain("date_trunc('hour', now())")
    for (const p of params) {
      expect(p).not.toBeInstanceOf(Date)
      if (typeof p === "string") expect(p).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    }
  })

  it("rejects out-of-enum and malformed fields with 400 and no insert", async () => {
    for (const body of [
      { ...valid, stage: "opened" },
      { ...valid, flavor: "carrier-pigeon" },
      { ...valid, amount_bucket: "<1000" },
      { ...valid, amount_bucket: "any" }, // a request link's bucket, never a paylink's
      { ...valid, amount_bucket: "Unknown" },
      { stage: "created", flavor: "direct", amount_bucket: "<50" }, // missing ph
      { ...valid, paylink_ph: "zz".repeat(32) }, // non-hex
      { ...valid, paylink_ph: "a".repeat(63) }, // wrong length
      { ...valid, app_version: "1.2.3!!" }, // outside token grammar
    ]) {
      const res = await post(body)
      expect(res.status).toBe(400)
    }
    expect(query).not.toHaveBeenCalled()
  })

  it("does not log the request body on 400", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    const marker = "f".repeat(64)
    await post({ ...valid, paylink_ph: marker, stage: "bogus" })
    for (const call of [...errSpy.mock.calls, ...warnSpy.mock.calls]) {
      expect(JSON.stringify(call)).not.toContain(marker)
    }
    errSpy.mockRestore()
    warnSpy.mockRestore()
  })

  it("maps an insert failure to a generic 500 logging only the pg error code", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    query.mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED password=hunter2"), { code: "57P01" }),
    )
    const res = await post(valid)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: "internal error" })
    expect(JSON.stringify(errSpy.mock.calls)).not.toContain("hunter2")
    errSpy.mockRestore()
  })

  // Last: the limiter counts every request this file has sent from 127.0.0.1.
  it("rate limits past the per-IP threshold", async () => {
    let last = 0
    for (let i = 0; i < 305; i++) {
      last = (await post(valid)).status
    }
    expect(last).toBe(429)
  })
})

// Tested through the resolver rather than createApp: app.ts imports @obsidion/core, whose dist
// only exists after a workspace build, and CI runs `pnpm test` straight after install.
describe("analytics pepper gate", () => {
  it("rejects an absent pepper", () => {
    expect(() => resolveAnalyticsPepper({})).toThrow(/ANALYTICS_PEPPER/)
  })

  it("rejects the SSM seeding sentinel", () => {
    expect(() => resolveAnalyticsPepper({ ANALYTICS_PEPPER: "REPLACE" })).toThrow(
      /ANALYTICS_PEPPER/,
    )
  })

  it("rejects a low-entropy pepper", () => {
    expect(() => resolveAnalyticsPepper({ ANALYTICS_PEPPER: "short-pepper" })).toThrow(
      /ANALYTICS_PEPPER/,
    )
  })

  it("returns a strong pepper unchanged", () => {
    expect(resolveAnalyticsPepper({ ANALYTICS_PEPPER: PEPPER })).toBe(PEPPER)
  })
})

describe("pepper version", () => {
  it("defaults to 1 when unset, empty, or malformed", () => {
    expect(resolvePepperVersion({})).toBe(1)
    expect(resolvePepperVersion({ ANALYTICS_PEPPER_VERSION: "" })).toBe(1)
    expect(resolvePepperVersion({ ANALYTICS_PEPPER_VERSION: "not-a-number" })).toBe(1)
  })

  it("uses a configured version so a rotation can partition history", () => {
    expect(resolvePepperVersion({ ANALYTICS_PEPPER_VERSION: "2" })).toBe(2)
  })
})
