import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createServer, type Server } from "node:http"
import { installBlockedPortFetch } from "../src/blockedPortFetch.ts"

// 6566 is on the WHATWG bad-port list, so plain `fetch` refuses it.
const url = "http://127.0.0.1:6566/echo"
const original = globalThis.fetch
let server: Server

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      res.writeHead(201, { "content-type": "application/json" })
      res.end(JSON.stringify({ method: req.method, body: Buffer.concat(chunks).toString() }))
    })
  })
  await new Promise<void>((resolve) => server.listen(6566, "127.0.0.1", resolve))
})

afterAll(async () => {
  globalThis.fetch = original
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe("installBlockedPortFetch", () => {
  it("fetch alone refuses a bad port", async () => {
    await expect(original(url)).rejects.toMatchObject({ cause: { message: "bad port" } })
  })

  it("falls back to node:http for a bad port, body and status intact", async () => {
    installBlockedPortFetch()
    const res = await fetch(url, { method: "POST", body: "hello" })
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ method: "POST", body: "hello" })
  })
})
