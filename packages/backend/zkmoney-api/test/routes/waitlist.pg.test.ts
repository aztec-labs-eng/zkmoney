/**
 * Runs the waitlist upsert on real PostgreSQL: a repeat signup adds its lists and interests to the
 * row, replaces an answer only with a new one, and keeps the first tagged visit's utm tags.
 * globalSetup applied every migration twice already.
 */
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"
import pg from "pg"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { createWaitlistRouter } from "../../src/routes/waitlist.js"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const app = express()
app.use(express.json({ type: ["application/json", "text/plain"] }))
app.use("/waitlist", createWaitlistRouter(pool))

let server: Server
let url: string

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/waitlist`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await pool.end()
})

beforeEach(async () => {
  await pool.query("TRUNCATE waitlist_signups")
})

async function join(body: Record<string, unknown>) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify({ email: "ada@example.com", ...body }),
  })
  expect(res.status).toBe(204)
}

async function row() {
  const { rows } = await pool.query(
    `SELECT email, source, lists, interests, phone_platform, card_region, feature_suggestion,
       utm_source, utm_medium, utm_campaign, created_at, updated_at
     FROM waitlist_signups`,
  )
  expect(rows).toHaveLength(1)
  return rows[0]
}

describe("waitlist upsert", () => {
  it("keeps one row per email and merges every list and interest it joined", async () => {
    await join({ list: "general", interests: ["app"], phone: "iphone" })
    await join({ list: "card", region: "south-asia" })
    await join({ email: "ADA@example.com", list: "beta" })
    expect(await row()).toMatchObject({
      lists: ["beta", "card", "general"],
      interests: ["app", "beta", "card"],
      phone_platform: "iphone",
      card_region: "south-asia",
    })
  })

  it("replaces an answer only with a new one", async () => {
    await join({ list: "general", interests: ["beta"], suggestion: "Split bills" })
    await join({ list: "general", interests: ["beta"] })
    expect((await row()).feature_suggestion).toBe("Split bills")
    await join({ list: "general", interests: ["beta"], suggestion: "Recurring sends" })
    expect((await row()).feature_suggestion).toBe("Recurring sends")
  })

  it("keeps the first tagged visit's utm tags and source", async () => {
    await join({ list: "general", interests: ["app"] })
    await join({ list: "card", source: "email", utm_source: "email", utm_campaign: "card" })
    await join({ list: "beta", source: "x-ads", utm_source: "x", utm_medium: "paid" })
    expect(await row()).toMatchObject({
      source: "direct",
      utm_source: "email",
      utm_medium: null,
      utm_campaign: "card",
    })
  })

  it("moves updated_at on a repeat signup and keeps created_at", async () => {
    await join({ list: "app" })
    const first = await row()
    await join({ list: "beta" })
    const second = await row()
    expect(second.created_at).toEqual(first.created_at)
    expect(second.updated_at.getTime()).toBeGreaterThanOrEqual(first.updated_at.getTime())
  })

  it("files a row from a server that names no list under the app", async () => {
    await pool.query("INSERT INTO waitlist_signups (email, source) VALUES ($1, 'direct')", [
      "ada@example.com",
    ])
    expect(await row()).toMatchObject({ lists: ["app"], interests: ["app"] })
  })

  it("refuses a suggestion over 280 characters in the table too", async () => {
    await expect(
      pool.query(
        "INSERT INTO waitlist_signups (email, source, feature_suggestion) VALUES ($1, 'direct', $2)",
        ["bob@example.com", "s".repeat(281)],
      ),
    ).rejects.toThrow(/check constraint/)
  })
})
