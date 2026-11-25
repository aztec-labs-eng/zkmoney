import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createFeedbackRouter } from "../../src/routes/feedback.js"
import type { Pool } from "../../src/db/pool.js"
import type { Mailer } from "../../src/mailgun.js"

// Route-level coverage without Mailgun or Postgres: a stub mailer captures the outgoing email and a
// stub pool the bug_reports writes.
const send = vi.fn<Mailer["send"]>(async () => true)
const mailer: Mailer = { send }
const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [], rowCount: 1 }))
const pool = { query } as unknown as Pool

const app = express()
// The 5/min/IP limiter would trip across this suite's requests; trust proxy + a unique
// x-forwarded-for per request keeps every call under it.
app.set("trust proxy", true)
app.use(express.json({ limit: "16kb" }))
app.use("/feedback", createFeedbackRouter(mailer, pool, "staging"))
app.use("/feedback-mainnet", createFeedbackRouter(mailer, pool, "mainnet"))
app.use("/feedback-off", createFeedbackRouter(undefined, pool, "staging"))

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
  send.mockClear()
  send.mockResolvedValue(true)
  query.mockClear()
})

const STAGING_ID = /^bug-staging-[0-9a-f]{24}$/

let nextIp = 1
const post = (body: unknown, path = "/feedback") =>
  fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "test-agent/1.0",
      "x-forwarded-for": `10.0.0.${nextIp++}`,
    },
    body: JSON.stringify(body),
  })

describe("POST /feedback", () => {
  it("relays feedback with rating and text as an email", async () => {
    const res = await post({
      kind: "feedback",
      rating: "good",
      text: "Love the paylinks",
      session_id: "r1",
      platform: "web",
      app_version: "1.2.3",
    })
    expect(res.status).toBe(204)
    expect(send).toHaveBeenCalledOnce()
    const [subject, text] = send.mock.calls[0]
    expect(subject).toBe("[zk.money] Feedback — good")
    expect(text).toContain("Rating: good")
    expect(text).toContain("Message:\nLove the paylinks")
    expect(text).toContain("Platform: web")
    expect(text).toContain("App version: 1.2.3")
    expect(text).toContain("Report id: r1")
    expect(text).toContain("User agent: test-agent/1.0")
  })

  it("accepts rating-only feedback", async () => {
    const res = await post({ kind: "feedback", rating: "bad" })
    expect(res.status).toBe(204)
    const [subject, text] = send.mock.calls[0]
    expect(subject).toBe("[zk.money] Feedback — bad")
    expect(text).not.toContain("Message:")
  })

  it("relays a bug report", async () => {
    const res = await post({ kind: "bug", text: "Balance not updating" })
    expect(res.status).toBe(201)
    const [subject, text] = send.mock.calls[0]
    expect(subject).toBe("[zk.money] Bug report")
    expect(text).toContain("Message:\nBalance not updating")
  })

  it("stores a bug report's id, emails it, and answers it", async () => {
    const res = await post({ kind: "bug", text: "Balance not updating", session_id: "r2" })
    expect(res.status).toBe(201)
    const { id } = (await res.json()) as { id: string }
    expect(id).toMatch(STAGING_ID)
    expect(query).toHaveBeenCalledOnce()
    expect(query.mock.calls[0]).toEqual(["INSERT INTO bug_reports (id) VALUES ($1)", [id]])
    const [, text] = send.mock.calls[0]
    expect(text).toContain(`Bug report id: ${id}`)
    expect(text).toContain("Report id: r2")
    expect(text).toContain("User agent: test-agent/1.0")
  })

  it("mints a fresh id per report, named for the API's network", async () => {
    const first = (await (await post({ kind: "bug", text: "a" })).json()) as { id: string }
    const second = (await (await post({ kind: "bug", text: "b" })).json()) as { id: string }
    expect(first.id).not.toBe(second.id)
    const mainnet = await post({ kind: "bug", text: "c" }, "/feedback-mainnet")
    expect(((await mainnet.json()) as { id: string }).id).toMatch(/^bug-mainnet-[0-9a-f]{24}$/)
  })

  it("stores nothing for feedback", async () => {
    const res = await post({ kind: "feedback", rating: "good", text: "Nice" })
    expect(res.status).toBe(204)
    expect(query).not.toHaveBeenCalled()
    expect(send.mock.calls[0][1]).not.toContain("Bug report id:")
  })

  it("deletes the stored id when the relay fails", async () => {
    send.mockResolvedValueOnce(false)
    const res = await post({ kind: "bug", text: "broken" })
    expect(res.status).toBe(502)
    const [[, [inserted]], [deleteSql, [deleted]]] = query.mock.calls as [string, string[]][]
    expect(deleteSql).toBe("DELETE FROM bug_reports WHERE id = $1")
    expect(deleted).toBe(inserted)
  })

  it("sends no email when the id cannot be stored", async () => {
    query.mockRejectedValueOnce(new Error("db down"))
    const res = await post({ kind: "bug", text: "broken" })
    expect(res.status).toBe(500)
    expect(send).not.toHaveBeenCalled()
  })

  it("rejects an empty submission and does not send", async () => {
    for (const body of [
      { kind: "feedback" },
      { kind: "feedback", text: "   " },
      { kind: "bug" },
      { kind: "bug", text: " ", rating: "bad" }, // a bug report needs text; rating doesn't stand in
    ]) {
      const res = await post(body)
      expect(res.status).toBe(400)
    }
    expect(send).not.toHaveBeenCalled()
  })

  it("rejects oversized text and an unknown kind", async () => {
    expect((await post({ kind: "feedback", text: "x".repeat(4_097) })).status).toBe(400)
    expect((await post({ kind: "praise", text: "hi" })).status).toBe(400)
    expect(send).not.toHaveBeenCalled()
  })

  it("returns 502 when the relay fails", async () => {
    send.mockResolvedValueOnce(false)
    const res = await post({ kind: "bug", text: "broken" })
    expect(res.status).toBe(502)
  })

  it("returns 503 when Mailgun is unconfigured, before storing anything", async () => {
    const res = await post({ kind: "bug", text: "broken" }, "/feedback-off")
    expect(res.status).toBe(503)
    expect(send).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })
})
