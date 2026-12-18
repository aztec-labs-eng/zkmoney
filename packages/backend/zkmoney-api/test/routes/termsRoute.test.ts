import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import express from "express"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { createTermsRouter } from "../../src/routes/terms.js"
import type { TermsDates } from "../../src/termsDates.js"

describe("GET /v1/terms", () => {
  let server: Server
  let baseUrl: string
  let current: () => Promise<TermsDates>

  beforeAll(async () => {
    const app = express()
    app.use("/v1/terms", createTermsRouter({ current: () => current() }))
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve())
    })
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it("answers each page's date with no key, cached for ten minutes", async () => {
    current = async () => ({ "https://a.example/terms": "2026-10-21" })
    const res = await fetch(`${baseUrl}/v1/terms`)
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("public, max-age=600")
    expect(await res.json()).toEqual({ pages: { "https://a.example/terms": "2026-10-21" } })
  })

  it("answers 503, uncached, when the dates can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    current = () => Promise.reject(new Error("boom"))
    const res = await fetch(`${baseUrl}/v1/terms`)
    expect(res.status).toBe(503)
    expect(res.headers.get("cache-control")).toBeNull()
    vi.restoreAllMocks()
  })
})
