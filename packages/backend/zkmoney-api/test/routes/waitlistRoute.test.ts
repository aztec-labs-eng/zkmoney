import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createWaitlistRouter } from "../../src/routes/waitlist.js"
import type { Pool } from "../../src/db/pool.js"

// Route-level coverage without a live Postgres: a stub pool captures the INSERT.
const query = vi.fn(async () => ({ rows: [] }))
const pool = { query } as unknown as Pool

const app = express()
app.use(express.json({ limit: "16kb", type: ["application/json", "text/plain"] }))
app.use("/waitlist", createWaitlistRouter(pool))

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
  query.mockReset()
  query.mockResolvedValue({ rows: [] })
})

// The page posts text/plain so the browser sends it without a preflight.
const post = (body: unknown) =>
  fetch(`${baseUrl}/waitlist`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify(body),
  })

const insertedParams = () => (query.mock.calls[0] as unknown as [string, unknown[]])[1]

describe("POST /waitlist", () => {
  it("stores a trimmed, lowercased email with its source and answers 204", async () => {
    const res = await post({ email: "  Ada@Example.COM ", source: "x-post" })
    expect(res.status).toBe(204)
    expect(query).toHaveBeenCalledOnce()
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain("INSERT INTO waitlist_signups")
    expect(sql).toContain("ON CONFLICT (email) DO NOTHING")
    expect(params).toEqual(["ada@example.com", "x-post"])
  })

  it("counts a signup without a source as direct", async () => {
    expect((await post({ email: "ada@example.com" })).status).toBe(204)
    expect(insertedParams()).toEqual(["ada@example.com", "direct"])
  })

  it.each([
    ["no email", { source: "direct" }],
    ["an email without a domain", { email: "ada@" }],
    ["text that is not an email", { email: "not an email" }],
    ["an email over 254 characters", { email: `${"a".repeat(250)}@example.com` }],
    ["an email that is not a string", { email: 42 }],
  ])("refuses %s with 400 and stores nothing", async (_, body) => {
    expect((await post(body)).status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })

  it("stores a source it does not know as other", async () => {
    expect((await post({ email: "ada@example.com", source: "newsletter" })).status).toBe(204)
    expect(insertedParams()).toEqual(["ada@example.com", "other"])
  })

  it("stores an internationalized email", async () => {
    expect((await post({ email: "zoë@exämple.com" })).status).toBe(204)
    expect(insertedParams()).toEqual(["zoë@exämple.com", "direct"])
  })

  it("answers a filled honeypot as usual and stores nothing", async () => {
    expect((await post({ email: "bot@example.com", website: "https://spam.example" })).status).toBe(
      204,
    )
    expect(query).not.toHaveBeenCalled()
  })

  it("answers a long or non-text honeypot value the same way", async () => {
    for (const website of ["x".repeat(5000), { url: "https://spam.example" }]) {
      expect((await post({ email: "bot@example.com", website })).status).toBe(204)
    }
    expect(query).not.toHaveBeenCalled()
  })

  it("answers 503 when Postgres fails", async () => {
    query.mockRejectedValueOnce(new Error("connection refused"))
    expect((await post({ email: "ada@example.com" })).status).toBe(503)
  })
})
