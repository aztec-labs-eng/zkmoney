import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { requireMetricsKey, resolveMetricsKey } from "../../src/metricsKey.js"

const KEY = "k".repeat(64)

const app = express()
app.use("/events", requireMetricsKey(KEY))
app.post("/events", (_req, res) => {
  res.status(204).end()
})

let server: Server
let baseUrl: string

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

const post = (headers: Record<string, string> = {}) =>
  fetch(`${baseUrl}/events`, { method: "POST", headers })

describe("resolveMetricsKey", () => {
  it("returns a valid key", () => {
    expect(resolveMetricsKey({ METRICS_KEY: KEY })).toBe(KEY)
  })

  it.each([
    ["unset", {}],
    ["the seeding sentinel", { METRICS_KEY: "REPLACE" }],
    ["under 32 chars", { METRICS_KEY: "short" }],
  ])("throws when %s", (_label, env) => {
    expect(() => resolveMetricsKey(env)).toThrow(/METRICS_KEY/)
  })
})

describe("requireMetricsKey", () => {
  it("passes a request with the matching key through to the route", async () => {
    const res = await post({ "x-metrics-key": KEY })
    expect(res.status).toBe(204)
  })

  it("rejects a missing key with 401", async () => {
    const res = await post()
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: "unauthorized" })
  })

  it("rejects a wrong key with 401", async () => {
    const res = await post({ "x-metrics-key": "m".repeat(64) })
    expect(res.status).toBe(401)
  })
})
