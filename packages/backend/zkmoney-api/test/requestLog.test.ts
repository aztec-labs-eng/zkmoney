import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { requestLog, xffHops } from "../src/requestLog.js"

const lines: Record<string, unknown>[] = []
const log = vi.spyOn(console, "log").mockImplementation((line: string) => {
  lines.push(JSON.parse(line))
})

const app = express()
app.set("trust proxy", 1)
app.use(requestLog)
app.use(express.json({ limit: "16kb" }))
app.get("/health", (_req, res) => res.json({ status: "ok" }))
app.use("/v1/usage/events", (_req, res) => res.status(204).end())

let server: Server
let baseUrl: string

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  log.mockRestore()
  return new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  lines.length = 0
})

const send = (path: string, init: RequestInit = {}) => fetch(`${baseUrl}${path}`, init)

describe("xffHops", () => {
  it.each([
    ["undefined", undefined, 0],
    ["empty", "", 0],
    ["the empty value the /svc proxy sends when the event carried none", ", 3.10.20.30", 1],
    ["one hop", "203.0.113.7", 1],
    ["the proxied chain", "203.0.113.7, 3.10.20.30, 130.176.1.1", 3],
  ])("counts %s", (_label, header, expected) => {
    expect(xffHops(header)).toBe(expected)
  })
})

describe("requestLog", () => {
  it("logs a 204 — the status that was previously invisible", async () => {
    const res = await send("/v1/usage/events", { method: "POST" })
    expect(res.status).toBe(204)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      at: "request",
      method: "POST",
      url: "/v1/usage/events",
      status: 204,
    })
    expect(lines[0].ms).toBeTypeOf("number")
  })

  it("logs an unmatched path, which answers with no handler of its own", async () => {
    const res = await send("/v1/usage/nope", { method: "POST" })
    expect(res.status).toBe(404)
    expect(lines[0]).toMatchObject({ url: "/v1/usage/nope", status: 404 })
  })

  it("reports originalUrl, not the mounted router's path", async () => {
    await send("/v1/usage/events/", { method: "POST" })
    expect(lines[0].url).toBe("/v1/usage/events/")
  })

  it("skips /health so ALB polling cannot bury the log", async () => {
    await send("/health")
    expect(lines).toHaveLength(0)
  })

  it("records the forwarded depth and what trust proxy resolved, never the addresses", async () => {
    await send("/v1/usage/events", {
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.7, 3.10.20.30, 130.176.1.1" },
    })
    expect(lines[0]).toMatchObject({ hops: 3, trusted: 1 })
    expect(JSON.stringify(lines[0])).not.toContain("203.0.113.7")
  })
})
