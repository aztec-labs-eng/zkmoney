import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createErrorReportsRouter } from "../../src/routes/errorReports.js"
import type { Pool } from "../../src/db/pool.js"

// Route-level coverage without a live Postgres: a stub pool captures the INSERT.
const query = vi.fn(async () => ({ rows: [] }))
const pool = { query } as unknown as Pool

const app = express()
app.use(express.json({ limit: "16kb" }))
// No limiters, so the body tests never trip the per-IP limit.
app.use("/error-reports", createErrorReportsRouter(pool, "staging", []))
app.use("/limited", createErrorReportsRouter(pool, "staging"))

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

const post = (body: unknown, path = "/error-reports") =>
  fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "test-agent/1.0" },
    body: JSON.stringify(body),
  })

const insertedParams = () => {
  expect(query).toHaveBeenCalledOnce()
  const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
  expect(sql).toContain("INSERT INTO error_reports")
  return params
}

const env = {
  device_class: "laptop",
  os: "macos",
  os_major: 15,
  browser: "chrome",
  browser_major: 140,
  provider: "icloud_keychain",
}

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
    expect(insertedParams()).toEqual([
      "Unexpected error",
      "Paylink creation failed: sponsor unreachable",
      "Error: Paylink creation failed\n    at createPaylink (paylink.ts:42)",
      "unhandled",
      "s1",
      "web",
      "1.2.3",
      "test-agent/1.0",
      "staging",
      null,
    ])
  })

  it("stores a valid env as JSON", async () => {
    const res = await post({ title: "t", message: "m", env })
    expect(res.status).toBe(204)
    const stored = insertedParams()[9]
    expect(typeof stored).toBe("string")
    expect(JSON.parse(stored as string)).toEqual(env)
  })

  it.each([
    ["one no UUID version names", "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f"],
    ["Chrome's", "adce0002-35bc-c60a-648b-0b25f1f05503"],
  ])("stores an unnamed provider's AAGUID, %s", async (_case, aaguid) => {
    const withId = { ...env, provider: "other", aaguid }
    expect((await post({ title: "t", message: "m", env: withId })).status).toBe(204)
    expect(JSON.parse(insertedParams()[9] as string)).toEqual(withId)
  })

  it("stores an env without majors", async () => {
    const { os_major: _os, browser_major: _browser, ...families } = env
    expect((await post({ title: "t", message: "m", env: families })).status).toBe(204)
    expect(JSON.parse(insertedParams()[9] as string)).toEqual(families)
  })

  it.each([
    ["an unlisted provider", { ...env, provider: "lastpass" }],
    ["a negative major", { ...env, os_major: -1 }],
    ["a fractional major", { ...env, os_major: 15.5 }],
    ["a major above the range", { ...env, browser_major: 1_000 }],
    ["a string major", { ...env, os_major: "15" }],
    ["an extra key", { ...env, credential_id: "c1" }],
    ["the ceremony event's made_on, which the env never carries", { ...env, made_on: "mac_qr" }],
    ["an uppercase AAGUID", { ...env, aaguid: "ADCE0002-35BC-C60A-648B-0B25F1F05503" }],
    ["an AAGUID that is not UUID-shaped", { ...env, aaguid: "adce000235bcc60a648b0b25f1f05503" }],
    ["a numeric AAGUID", { ...env, aaguid: 1 }],
    ["an empty AAGUID", { ...env, aaguid: "" }],
    ["a missing family", { device_class: "phone", os: "ios", browser: "safari" }],
    ["a non-object", "laptop"],
    ["null", null],
  ])("accepts the report and stores a null env for %s", async (_case, invalid) => {
    const res = await post({ title: "Unexpected error", message: "m", env: invalid })
    expect(res.status).toBe(204)
    const params = insertedParams()
    expect(params.slice(0, 2)).toEqual(["Unexpected error", "m"])
    expect(params[9]).toBeNull()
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

  it("limits one address to five reports a minute by default", async () => {
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) {
      statuses.push((await post({ title: "t", message: "m" }, "/limited")).status)
    }
    expect(statuses).toEqual([204, 204, 204, 204, 204, 429])
    expect(query).toHaveBeenCalledTimes(5)
  })
})
