import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createWaitlistRouter, csvField, resolveExportKey } from "../../src/routes/waitlist.js"
import type { Pool } from "../../src/db/pool.js"

// Route-level coverage without a live Postgres: a stub pool captures the upsert.
// test/routes/waitlist.pg.test.ts runs the upsert on a real database.
const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as unknown[] }))
const pool = { query } as unknown as Pool
const EXPORT_KEY = "k".repeat(40)

const app = express()
app.use(express.json({ limit: "16kb", type: ["application/json", "text/plain"] }))
app.use("/waitlist", createWaitlistRouter(pool, EXPORT_KEY))
app.use("/closed", createWaitlistRouter(pool))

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

describe("GET /waitlist/export.csv", () => {
  const get = (path: string, password?: string) =>
    fetch(`${baseUrl}${path}`, {
      headers:
        password === undefined
          ? {}
          : { authorization: `Basic ${Buffer.from(`maria:${password}`).toString("base64")}` },
    })

  it("asks a browser for the password and reads nothing without it", async () => {
    for (const password of [undefined, "wrong"]) {
      const res = await get("/waitlist/export.csv", password)
      expect(res.status).toBe(401)
      expect(res.headers.get("www-authenticate")).toContain("Basic")
    }
    expect(query).not.toHaveBeenCalled()
  })

  it("downloads every signup, newest first, as CSV", async () => {
    query.mockResolvedValueOnce({
      rows: [
        {
          created_at: new Date("2026-12-17T10:00:00Z"),
          updated_at: new Date("2026-12-17T10:05:00Z"),
          email: "ada@example.com",
          lists: ["card", "general"],
          interests: ["app", "card"],
          phone_platform: "iphone",
          card_region: "north-america",
          source: "x-post",
          utm_source: "x",
          utm_medium: null,
          utm_campaign: "card",
          feature_suggestion: 'Say "hi", please',
        },
      ],
    })
    const res = await get("/waitlist/export.csv", EXPORT_KEY)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/csv")
    expect(res.headers.get("content-disposition")).toMatch(
      /attachment; filename="zk-money-waitlist-/,
    )
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(query.mock.calls[0][0]).toContain("ORDER BY created_at DESC")
    expect((await res.text()).split("\r\n")).toEqual([
      "created_at,updated_at,email,lists,interests,phone_platform,card_region,source,utm_source,utm_medium,utm_campaign,feature_suggestion",
      '2026-12-17T10:00:00.000Z,2026-12-17T10:05:00.000Z,ada@example.com,card general,app card,iphone,north-america,x-post,x,,card,"Say ""hi"", please"',
      "",
    ])
  })

  it("does not exist on a tier without an export key", async () => {
    expect((await get("/closed/export.csv", EXPORT_KEY)).status).toBe(404)
  })
})

describe("csvField", () => {
  it.each(["=HYPERLINK(1)", "+1", "-1", "@SUM(A1)"])(
    "keeps a spreadsheet from running %s as a formula",
    (text) => {
      expect(csvField(text)).toBe(`'${text}`)
    },
  )
})

describe("resolveExportKey", () => {
  it("turns the export off without a key, with the seeding sentinel, or with a short key", () => {
    for (const key of [undefined, "", "REPLACE", "short"]) {
      expect(resolveExportKey({ WAITLIST_EXPORT_KEY: key })).toBeUndefined()
    }
    expect(resolveExportKey({ WAITLIST_EXPORT_KEY: EXPORT_KEY })).toBe(EXPORT_KEY)
  })
})
