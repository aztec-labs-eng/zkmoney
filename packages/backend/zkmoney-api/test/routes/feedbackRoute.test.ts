import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createFeedbackRouter } from "../../src/routes/feedback.js"
import type { Mailer } from "../../src/mailgun.js"

// Route-level coverage without Mailgun: a stub mailer captures the outgoing email.
const send = vi.fn<Mailer["send"]>(async () => true)
const mailer: Mailer = { send }

const app = express()
// The 5/min/IP limiter would trip across this suite's requests; trust proxy + a unique
// x-forwarded-for per request keeps every call under it.
app.set("trust proxy", true)
app.use(express.json({ limit: "16kb" }))
app.use("/feedback", createFeedbackRouter(mailer))
app.use("/feedback-off", createFeedbackRouter(undefined))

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
})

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
    expect(res.status).toBe(204)
    const [subject, text] = send.mock.calls[0]
    expect(subject).toBe("[zk.money] Bug report")
    expect(text).toContain("Message:\nBalance not updating")
    expect(text).not.toContain("Bug report id:")
  })

  it("mails a bug report's id, which CI later finds in its Linear issue", async () => {
    const id = "bug-mainnet-0123456789abcdef01234567"
    const res = await post({ kind: "bug", text: "Balance not updating", bug_report_id: id })
    expect(res.status).toBe(204)
    expect(send.mock.calls[0][1]).toContain(`Bug report id: ${id}`)
  })

  it("rejects a bug report id that is not one a wallet mints, and does not send", async () => {
    for (const bug_report_id of [
      "bug-testnet-0123456789abcdef01234567",
      "bug-mainnet-0123456789ABCDEF01234567",
      "bug-mainnet-0123456789abcdef0123456",
      "bug-mainnet-0123456789abcdef01234567\nSpoofed: line",
    ]) {
      const res = await post({ kind: "bug", text: "Broken", bug_report_id })
      expect(res.status).toBe(400)
    }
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

  it("returns 503 when Mailgun is unconfigured", async () => {
    const res = await post({ kind: "bug", text: "broken" }, "/feedback-off")
    expect(res.status).toBe(503)
    expect(send).not.toHaveBeenCalled()
  })
})
