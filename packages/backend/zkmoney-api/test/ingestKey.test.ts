import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { INGEST_KEY_HEADER, requireIngestKey, resolveIngestKey } from "../src/ingestKey.js"

const KEY = "k".repeat(32)

describe("resolveIngestKey", () => {
  it("treats unset, empty, and the seeding sentinel as off", () => {
    expect(resolveIngestKey({})).toBeUndefined()
    expect(resolveIngestKey({ ANALYTICS_INGEST_KEY: "" })).toBeUndefined()
    expect(resolveIngestKey({ ANALYTICS_INGEST_KEY: "REPLACE" })).toBeUndefined()
  })

  it("refuses a weak key, takes a real one", () => {
    expect(() => resolveIngestKey({ ANALYTICS_INGEST_KEY: "short" })).toThrow(/32 chars/)
    expect(resolveIngestKey({ ANALYTICS_INGEST_KEY: KEY })).toBe(KEY)
  })
})

// Both modes served at once, so one server covers configured and unconfigured.
const app = express()
const ok = (_req: express.Request, res: express.Response) => res.json({ ok: true })
app.get("/gated", requireIngestKey(KEY), ok)
app.get("/open", requireIngestKey(undefined), ok)

let server: Server
let baseUrl: string

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${baseUrl}${path}`, { headers })

describe("requireIngestKey", () => {
  it("passes everything through when no key is configured", async () => {
    expect((await get("/open")).status).toBe(200)
  })

  it("rejects a missing or wrong key", async () => {
    expect((await get("/gated")).status).toBe(401)
    expect((await get("/gated", { [INGEST_KEY_HEADER]: "x".repeat(32) })).status).toBe(401)
    // A prefix must fail on length — timingSafeEqual throws on unequal ones.
    expect((await get("/gated", { [INGEST_KEY_HEADER]: KEY.slice(0, 16) })).status).toBe(401)
  })

  it("accepts the configured key", async () => {
    expect((await get("/gated", { [INGEST_KEY_HEADER]: KEY })).status).toBe(200)
  })
})
