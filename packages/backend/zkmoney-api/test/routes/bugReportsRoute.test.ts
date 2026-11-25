import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import {
  BUG_REPORT_ID,
  bugReportNetwork,
  createBugReportsRouter,
  mintBugReportId,
  resolveBugReportsKey,
} from "../../src/routes/bugReports.js"
import type { Pool } from "../../src/db/pool.js"
import { requireMetricsKey } from "../../src/metricsKey.js"

// Route-level coverage without Postgres: a stub pool answers and captures each query.
const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({
  rows: [] as unknown[],
  rowCount: 0,
}))
const pool = { query } as unknown as Pool

const INGEST_KEY = "i".repeat(64)
const KEY = "b".repeat(64)
const gate = requireMetricsKey(INGEST_KEY)

const app = express()
app.use(express.json({ limit: "16kb" }))
app.use("/staging", createBugReportsRouter(pool, "staging", gate, KEY))
app.use("/mainnet", createBugReportsRouter(pool, "mainnet", gate, KEY))
app.use("/unkeyed", createBugReportsRouter(pool, "staging", gate, undefined))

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

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
const status = (path: string, body: unknown) =>
  post(`${path}/status`, body, { "x-metrics-key": INGEST_KEY })
const fixed = (path: string, body: unknown, key = KEY) =>
  post(`${path}/fixed`, body, { authorization: `Bearer ${key}` })

const staging = (n: number) => `bug-staging-${n.toString(16).padStart(24, "0")}`
const mainnet = (n: number) => `bug-mainnet-${n.toString(16).padStart(24, "0")}`

describe("ids", () => {
  it("mints 96 random bits named for the network", () => {
    const id = mintBugReportId("staging")
    expect(id).toMatch(/^bug-staging-[0-9a-f]{24}$/)
    expect(mintBugReportId("mainnet")).toMatch(/^bug-mainnet-[0-9a-f]{24}$/)
    expect(mintBugReportId("staging")).not.toBe(id)
  })

  it("names mainnet only for prod", () => {
    expect(bugReportNetwork({ OBSIDION_TIER: "prod" })).toBe("mainnet")
    for (const tier of ["dev", "staging", "playground"]) {
      expect(bugReportNetwork({ OBSIDION_TIER: tier })).toBe("staging")
    }
    expect(bugReportNetwork({})).toBe("staging")
  })

  it("accepts only the exact format", () => {
    expect(BUG_REPORT_ID.test(staging(1))).toBe(true)
    for (const id of [
      "bug-testnet-" + "0".repeat(24),
      "bug-staging-" + "0".repeat(23),
      "bug-staging-" + "A".repeat(24),
      " bug-staging-" + "0".repeat(24),
    ]) {
      expect(BUG_REPORT_ID.test(id)).toBe(false)
    }
  })

  it.each([
    ["unset", {}],
    ["the seeding sentinel", { BUG_REPORTS_KEY: "REPLACE" }],
    ["under 32 chars", { BUG_REPORTS_KEY: "short" }],
  ])("treats a key that is %s as unconfigured", (_label, env) => {
    expect(resolveBugReportsKey(env)).toBeUndefined()
  })
})

describe("POST /status", () => {
  it("needs the ingest key", async () => {
    const res = await post("/staging/status", { ids: [staging(1)] })
    expect(res.status).toBe(401)
    expect(query).not.toHaveBeenCalled()
  })

  it("answers only the fixed ids the database holds", async () => {
    query.mockResolvedValueOnce({
      rows: [{ id: staging(1), fixed_at: new Date("2026-11-20T10:00:00Z") }],
      rowCount: 1,
    })
    const res = await status("/staging", { ids: [staging(1), staging(2)] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      fixed: [{ id: staging(1), fixed_at: "2026-11-20T10:00:00.000Z" }],
    })
    const [sql, params] = query.mock.calls[0]
    expect(sql).toContain("fixed_at IS NOT NULL")
    expect(params).toEqual([[staging(1), staging(2)]])
  })

  it("rejects an empty, oversized or malformed list", async () => {
    for (const body of [
      {},
      { ids: [] },
      { ids: Array.from({ length: 51 }, (_, i) => staging(i)) },
      { ids: ["bug-staging-nothex"] },
      { ids: [42] },
    ]) {
      expect((await status("/staging", body)).status).toBe(400)
    }
    expect(query).not.toHaveBeenCalled()
  })
})

describe("POST /fixed", () => {
  it("answers 503 without a key, whatever the caller sends", async () => {
    expect((await fixed("/unkeyed", { ids: [staging(1)] })).status).toBe(503)
    expect(query).not.toHaveBeenCalled()
  })

  it("refuses a missing or wrong key, and the ingest key", async () => {
    expect((await post("/staging/fixed", { ids: [staging(1)] })).status).toBe(401)
    expect((await fixed("/staging", { ids: [staging(1)] }, "w".repeat(64))).status).toBe(401)
    expect((await fixed("/staging", { ids: [staging(1)] }, INGEST_KEY)).status).toBe(401)
    expect(query).not.toHaveBeenCalled()
  })

  it("marks only this network's ids", async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 1 })
    const res = await fixed("/staging", { ids: [staging(1), mainnet(1)] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ marked: 1 })
    const [sql, params] = query.mock.calls[0]
    expect(sql).toContain("AND fixed_at IS NULL")
    expect(params).toEqual([[staging(1)]])

    await fixed("/mainnet", { ids: [staging(2), mainnet(2)] })
    expect(query.mock.calls[1][1]).toEqual([[mainnet(2)]])
  })

  it("rejects an empty, oversized or malformed list", async () => {
    for (const body of [
      { ids: [] },
      { ids: Array.from({ length: 201 }, (_, i) => staging(i)) },
      { ids: ["ZKM-123"] },
    ]) {
      expect((await fixed("/staging", body)).status).toBe(400)
    }
    expect(query).not.toHaveBeenCalled()
  })
})
