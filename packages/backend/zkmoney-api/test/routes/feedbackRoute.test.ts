import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createFeedbackRouter, emailSubject, type Feedback } from "../../src/routes/feedback.js"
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

const submissionIdOf = (subject: string) => /#([0-9a-f]{8})/.exec(subject)?.[1]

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
    expect(subject).toMatch(/^\[zk\.money\] Feedback — good #[0-9a-f]{8} — Love the paylinks$/)
    expect(text).toContain("Rating: good")
    expect(text).toContain("Message:\nLove the paylinks")
    expect(text).toContain("Platform: web")
    expect(text).toContain("App version: 1.2.3")
    expect(text).toContain("Report id: r1")
    expect(text).toContain(`Submission id: ${submissionIdOf(subject)}`)
    expect(text).toContain("User agent: test-agent/1.0")
  })

  it("accepts rating-only feedback", async () => {
    const res = await post({ kind: "feedback", rating: "bad" })
    expect(res.status).toBe(204)
    const [subject, text] = send.mock.calls[0]
    expect(subject).toMatch(/^\[zk\.money\] Feedback — bad #[0-9a-f]{8}$/)
    expect(text).not.toContain("Message:")
  })

  it("relays a bug report", async () => {
    const res = await post({ kind: "bug", text: "Balance not updating" })
    expect(res.status).toBe(204)
    const [subject, text] = send.mock.calls[0]
    expect(subject).toMatch(/^\[zk\.money\] Bug report #[0-9a-f]{8} — Balance not updating$/)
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

  it("gives every submission its own subject", async () => {
    const body = { kind: "bug", text: "Balance not updating", session_id: "same-browser" }
    expect((await post(body)).status).toBe(204)
    expect((await post(body)).status).toBe(204)
    const [[first], [second]] = send.mock.calls
    expect(first).not.toBe(second)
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

describe("emailSubject", () => {
  const cases: [string, Feedback, string][] = [
    [
      "cuts long text to its first 60 characters and adds an ellipsis",
      { kind: "bug", text: "a".repeat(100) },
      `[zk.money] Bug report #0a1b2c3d — ${"a".repeat(60)}…`,
    ],
    [
      "keeps text that fits whole",
      { kind: "bug", text: "a".repeat(60) },
      `[zk.money] Bug report #0a1b2c3d — ${"a".repeat(60)}`,
    ],
    [
      "cuts at a code point, never inside an emoji's surrogate pair",
      { kind: "bug", text: "😀".repeat(70) },
      `[zk.money] Bug report #0a1b2c3d — ${"😀".repeat(60)}…`,
    ],
    [
      "collapses the text to one line without CR, LF or control characters",
      {
        kind: "bug",
        text: "  Deposit stuck\r\nBcc: x@example.com\n\n\tafter\u0000refresh\u0007\u001b[0m \u202edone  ",
      },
      "[zk.money] Bug report #0a1b2c3d — Deposit stuck Bcc: x@example.com after refresh [0m done",
    ],
    [
      "leaves the snippet out of rating feedback whose text is only whitespace",
      { kind: "feedback", rating: "bad", text: " \n\t " },
      "[zk.money] Feedback — bad #0a1b2c3d",
    ],
    [
      "adds the snippet to feedback with text",
      { kind: "feedback", text: "Love the paylinks" },
      "[zk.money] Feedback #0a1b2c3d — Love the paylinks",
    ],
  ]

  it.each(cases)("%s", (_, feedback, subject) => {
    expect(emailSubject(feedback, "0a1b2c3d")).toBe(subject)
  })
})
