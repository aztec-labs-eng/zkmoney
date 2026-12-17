import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createWaitlistRouter } from "../../src/routes/waitlist.js"
import type { Pool } from "../../src/db/pool.js"

// Route-level coverage without a live Postgres: a stub pool captures the upsert.
// test/routes/waitlist.pg.test.ts runs the upsert on a real database.
const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as unknown[] }))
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

/** The upsert's parameters, by column. */
const stored = () => {
  const params = query.mock.calls[0][1] as unknown[]
  const [
    email,
    source,
    lists,
    interests,
    phone,
    region,
    suggestion,
    utmSource,
    utmMedium,
    utmCampaign,
  ] = params
  return {
    email,
    source,
    lists,
    interests,
    phone,
    region,
    suggestion,
    utmSource,
    utmMedium,
    utmCampaign,
  }
}

describe("POST /waitlist", () => {
  it("upserts a trimmed, lowercased email with its source and answers 204", async () => {
    const res = await post({ email: "  Ada@Example.COM ", list: "general", source: "x-post" })
    expect(res.status).toBe(204)
    expect(query).toHaveBeenCalledOnce()
    expect(query.mock.calls[0][0]).toContain("ON CONFLICT (email) DO UPDATE")
    expect(stored()).toMatchObject({
      email: "ada@example.com",
      source: "x-post",
      lists: ["general"],
    })
  })

  it("stores the general list's interests and answers", async () => {
    await post({
      email: "ada@example.com",
      list: "general",
      interests: ["card", "app", "beta"],
      phone: "android",
      region: "south-asia",
      suggestion: "  Split bills by percentage  ",
    })
    expect(stored()).toMatchObject({
      lists: ["general"],
      interests: ["app", "card", "beta"],
      phone: "android",
      region: "south-asia",
      suggestion: "Split bills by percentage",
    })
  })

  it.each([
    ["app", ["app"]],
    ["card", ["card"]],
    ["beta", ["beta"]],
  ])("counts joining the %s list as that interest", async (list, interests) => {
    await post({ email: "ada@example.com", list })
    expect(stored()).toMatchObject({ lists: [list], interests })
  })

  it("files a signup without a list, from /mobile-waitlist/, under the app", async () => {
    expect((await post({ email: "ada@example.com" })).status).toBe(204)
    expect(stored()).toMatchObject({ source: "direct", lists: ["app"], interests: ["app"] })
  })

  it("drops answers it does not know and keeps the signup", async () => {
    await post({
      email: "ada@example.com",
      list: "general",
      interests: ["card", "savings", 7],
      phone: "blackberry",
      region: "atlantis",
    })
    expect(stored()).toMatchObject({ interests: ["card"], phone: null, region: null })
  })

  it("reads the general form's Latin America as the Card's Latin America and Caribbean", async () => {
    await post({ email: "ada@example.com", list: "card", region: "latin-america" })
    expect(stored().region).toBe("latin-america-caribbean")
  })

  it("keeps utm tags as sent, cut to 100 characters, and leaves out empty ones", async () => {
    await post({
      email: "ada@example.com",
      list: "beta",
      utm_source: " newsletter ",
      utm_medium: "",
      utm_campaign: "c".repeat(150),
    })
    expect(stored()).toMatchObject({
      utmSource: "newsletter",
      utmMedium: null,
      utmCampaign: "c".repeat(100),
    })
  })

  it("stores no suggestion for blank text", async () => {
    await post({
      email: "ada@example.com",
      list: "general",
      interests: ["beta"],
      suggestion: "   ",
    })
    expect(stored().suggestion).toBeNull()
  })

  it.each([
    ["no email", { list: "general" }],
    ["an email without a domain", { email: "ada@" }],
    ["text that is not an email", { email: "not an email" }],
    ["an email over 254 characters", { email: `${"a".repeat(250)}@example.com` }],
    ["an email that is not a string", { email: 42 }],
  ])("refuses %s as an invalid email and stores nothing", async (_, body) => {
    const res = await post(body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "invalid email" })
    expect(query).not.toHaveBeenCalled()
  })

  it.each([
    ["a list it does not know", { list: "savings" }],
    ["a suggestion over 280 characters", { list: "general", suggestion: "s".repeat(281) }],
  ])("refuses %s as an invalid signup and stores nothing", async (_, body) => {
    const res = await post({ email: "ada@example.com", ...body })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "invalid signup" })
    expect(query).not.toHaveBeenCalled()
  })

  it("stores a source it does not know as other", async () => {
    expect((await post({ email: "ada@example.com", source: "newsletter" })).status).toBe(204)
    expect(stored().source).toBe("other")
  })

  it("stores a join from a link inside the wallet app under the wallet source", async () => {
    const res = await post({
      email: "ada@example.com",
      source: "wallet",
      utm_source: "wallet",
      utm_medium: "app",
      utm_campaign: "investments",
    })
    expect(res.status).toBe(204)
    expect(stored().source).toBe("wallet")
  })

  it("stores an internationalized email", async () => {
    expect((await post({ email: "zoë@exämple.com" })).status).toBe(204)
    expect(stored().email).toBe("zoë@exämple.com")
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
