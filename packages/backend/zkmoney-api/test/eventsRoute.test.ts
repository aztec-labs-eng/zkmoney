import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { EVENTS_GLOBAL_MAX, createEventsRouter } from "../src/routes/events.js"
import type { Pool } from "../src/db/pool.js"

// Route-level coverage without a live Postgres: a stub pool captures the INSERT.
const query = vi.fn(async () => ({ rows: [] }))
const pool = { query } as unknown as Pool

const app = express()
app.use(express.json({ limit: "16kb" }))
app.use("/events", createEventsRouter(pool))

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
  fetch(`${baseUrl}/events`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "test-agent/1.0" },
    body: JSON.stringify(body),
  })

describe("POST /events", () => {
  it("accepts a valid event with 204 and inserts the row", async () => {
    const res = await post({
      event: "onboarding_started",
      session_id: "s1",
      platform: "web",
      props: { a: 1 },
    })
    expect(res.status).toBe(204)
    expect(query).toHaveBeenCalledOnce()
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain("INSERT INTO events")
    expect(params).toEqual(["onboarding_started", "s1", "web", null, "test-agent/1.0", '{"a":1}'])
  })

  it("rejects an invalid body with 400 and no insert", async () => {
    const res = await post({})
    expect(res.status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })

  it("maps an insert failure to a generic 500 without leaking detail", async () => {
    query.mockRejectedValueOnce(new Error("connect ECONNREFUSED postgres:5432 password=hunter2"))
    const res = await post({ event: "e" })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: "internal error" })
  })

  // Last: the limiter is global, so it counts every request this file has already sent.
  it("rate limits past the global threshold", async () => {
    let last = 0
    for (let i = 0; i <= EVENTS_GLOBAL_MAX; i++) {
      last = (await post({ event: "rate_probe" })).status
    }
    expect(last).toBe(429)
  })
})
