import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { createApp } from "../../app.js"
import { errorHandler } from "../../src/errorHandler.js"

let server: Server
let baseUrl: string
let shutdown: () => Promise<void>

beforeAll(async () => {
  // As deployed: the task definition and image leave NODE_ENV unset. The pool never connects, and
  // without PostHog keys no forwarding job starts.
  vi.stubEnv("NODE_ENV", undefined)
  vi.stubEnv("DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:1/unused")
  vi.stubEnv("ANALYTICS_PEPPER", "p".repeat(64))
  vi.stubEnv("METRICS_KEY", "k".repeat(64))
  vi.stubEnv("POSTHOG_STAGING_API_KEY", undefined)
  vi.stubEnv("POSTHOG_PRODUCTION_API_KEY", undefined)
  const created = await createApp()
  shutdown = created.shutdown
  await new Promise<void>((resolve) => {
    server = created.app.listen(0, "127.0.0.1", () => resolve())
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await shutdown()
  vi.unstubAllEnvs()
})

describe("a body the parser rejects, sent without the metrics key", () => {
  it.each([
    ["malformed JSON", "/v1/usage/error-reports", "application/json", "{bad", 400],
    ["malformed text/plain", "/v1/usage/paylink-events", "text/plain", "{bad", 400],
    ["an oversize body", "/v1/usage/events", "application/json", `"${"a".repeat(17_000)}"`, 413],
    ["malformed JSON on an unrouted path", "/nope", "application/json", "{bad", 400],
  ])("%s gets a generic JSON error", async (_label, path, contentType, body, status) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    })
    expect(res.status).toBe(status)
    expect(res.headers.get("content-type")).toMatch(/^application\/json/)
    expect(await res.json()).toEqual({ error: "bad request" })
  })
})

it("answers an unexpected route error with a generic 500", async () => {
  const app = express()
  app.get("/boom", () => {
    throw new Error("connect ECONNREFUSED postgres://user:secret@10.0.0.1:5432")
  })
  app.use(errorHandler)
  const boom = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => boom.once("listening", resolve))
  try {
    const res = await fetch(`http://127.0.0.1:${(boom.address() as AddressInfo).port}/boom`)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: "internal error" })
  } finally {
    await new Promise<void>((resolve) => boom.close(() => resolve()))
  }
})
