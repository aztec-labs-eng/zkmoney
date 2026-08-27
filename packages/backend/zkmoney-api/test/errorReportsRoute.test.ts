import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createErrorReportsRouter } from "../src/routes/errorReports.js"
import type { Pool } from "../src/db/pool.js"

// Route-level coverage without a live Postgres: a stub pool captures the INSERT.
const query = vi.fn(async () => ({ rows: [] }))
const pool = { query } as unknown as Pool

const app = express()
app.use(express.json({ limit: "16kb" }))
app.use("/error-reports", createErrorReportsRouter(pool))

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

const post = (body: unknown) =>
  fetch(`${baseUrl}/error-reports`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "test-agent/1.0" },
    body: JSON.stringify(body),
  })

describe("POST /error-reports", () => {
  it("accepts a report with a stack and inserts the row", async () => {
    const res = await post({
      title: "Unexpected error",
      message: "Paylink creation failed: sponsor unreachable",
      detail: "Error: Paylink creation failed\n    at createPaylink (paylink.ts:42)",
      context: "unhandled",
      session_id: "s1",
      platform: "web",
      app_version: "1.2.3",
    })
    expect(res.status).toBe(204)
    expect(query).toHaveBeenCalledOnce()
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain("INSERT INTO error_reports")
    expect(params).toEqual([
      "Unexpected error",
      "Paylink creation failed: sponsor unreachable",
      "Error: Paylink creation failed\n    at createPaylink (paylink.ts:42)",
      "unhandled",
      "s1",
      "web",
      "1.2.3",
      "test-agent/1.0",
    ])
  })

  it("logs the report's shape without its free text", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    try {
      await post({
        title: "Sweep failed",
        message: "These deposit details point to 0xdeadbeef",
        detail: "at sweep (sipaSweep.ts:165) tag=alice.zk",
        context: "deposit:sweep",
        platform: "web",
      })
      expect(log).toHaveBeenCalledOnce()
      const [tag, fields] = log.mock.calls[0] as unknown as [string, Record<string, unknown>]
      expect(tag).toBe("[error-reports] stored")
      expect(fields).toMatchObject({
        title: "Sweep failed",
        context: "deposit:sweep",
        platform: "web",
        messageChars: 41,
        detailChars: 40,
      })
      // The whole point: nothing logged may quote the report body.
      const line = JSON.stringify(fields)
      expect(line).not.toContain("0xdeadbeef")
      expect(line).not.toContain("alice.zk")
    } finally {
      log.mockRestore()
    }
  })

  it("rejects a body without title/message and does not insert", async () => {
    const res = await post({ detail: "stack only" })
    expect(res.status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })

  it("rejects an oversized detail", async () => {
    const res = await post({ title: "t", message: "m", detail: "x".repeat(10_001) })
    expect(res.status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })
})
