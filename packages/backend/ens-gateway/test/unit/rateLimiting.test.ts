/**
 * Unit tests for the rate-limiting middleware — ensures disabled mode is
 * a pass-through, limits kick in at the documented thresholds, and the
 * error body shape matches what the mobile/CLI clients already handle.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest"
import type { Server } from "node:http"
import express from "express"

import { resolverLimiter, registerLimiter } from "../../src/middleware/rateLimiting.js"

async function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const addr = server.address() as { port: number }
      resolve({ server, baseUrl: `http://localhost:${addr.port}` })
    })
  })
}

describe("rateLimiting — disabled=true pass-through", () => {
  let server: Server
  let baseUrl: string

  beforeAll(async () => {
    const app = express()
    // trust proxy so express-rate-limit is happy in test env
    app.set("trust proxy", true)
    app.use(resolverLimiter(true))
    app.get("/ping", (_req, res) => res.status(200).json({ ok: true }))
    ;({ server, baseUrl } = await startServer(app))
  })

  afterAll(() => {
    server?.close()
  })

  it("allows unlimited requests when disabled", async () => {
    for (let i = 0; i < 120; i++) {
      const res = await fetch(`${baseUrl}/ping`)
      expect(res.status).toBe(200)
    }
  })
})

describe("resolverLimiter — active mode", () => {
  let server: Server
  let baseUrl: string

  beforeAll(async () => {
    const app = express()
    app.set("trust proxy", true)
    app.use(resolverLimiter(false))
    app.get("/ping", (_req, res) => res.status(200).json({ ok: true }))
    ;({ server, baseUrl } = await startServer(app))
  })

  afterAll(() => {
    server?.close()
  })

  it("returns 429 with the expected error body after exceeding the threshold", async () => {
    // Blast past the 60/min limit. In the test env all requests come from
    // the same IP (::1) so they share a bucket.
    let last: Response | null = null
    for (let i = 0; i < 65; i++) {
      last = await fetch(`${baseUrl}/ping`)
    }
    expect(last).not.toBeNull()
    expect(last!.status).toBe(429)
    const body = await last!.json()
    expect(body.error).toBe("Too many resolver requests")
  })
})

describe("registerLimiter — active mode", () => {
  let server: Server
  let baseUrl: string

  beforeAll(async () => {
    const app = express()
    app.set("trust proxy", true)
    app.use(registerLimiter(false))
    app.post("/r", (_req, res) => res.status(201).json({ ok: true }))
    ;({ server, baseUrl } = await startServer(app))
  })

  afterAll(() => {
    server?.close()
  })

  it("returns 429 with 'Too many registration requests' after 10 hits", async () => {
    let last: Response | null = null
    for (let i = 0; i < 12; i++) {
      last = await fetch(`${baseUrl}/r`, { method: "POST" })
    }
    expect(last).not.toBeNull()
    expect(last!.status).toBe(429)
    const body = await last!.json()
    expect(body.error).toBe("Too many registration requests")
  })
})
