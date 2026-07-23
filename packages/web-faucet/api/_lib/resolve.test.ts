// Wiring tests for the resolve endpoint. Every case fails or returns before
// any RPC call, so the suite runs offline.

import { describe, expect, it } from "vitest"
import handler from "../resolve.js"

type MockRes = {
  statusCode: number
  body: unknown
  headers: Record<string, unknown>
}

function run(query: Record<string, string | string[]>, method = "GET"): Promise<MockRes> {
  const out: MockRes = { statusCode: 0, body: undefined, headers: {} }
  const res = {
    setHeader(name: string, value: unknown) {
      out.headers[name] = value
      return res
    },
    status(code: number) {
      out.statusCode = code
      return res
    },
    json(body: unknown) {
      out.body = body
      return res
    },
  }
  const req = { method, headers: {}, query }
  return (handler as unknown as (a: unknown, b: unknown) => Promise<MockRes>)(req, res).then(
    () => out,
  )
}

describe("GET /api/resolve", () => {
  it("rejects non-GET", async () => {
    const res = await run({ name: "vitalik.eth" }, "POST")
    expect(res.statusCode).toBe(405)
  })

  it("requires a name parameter", async () => {
    const res = await run({})
    expect(res.statusCode).toBe(400)
  })

  it("passes plain addresses through without resolving", async () => {
    const res = await run({ name: "0x6440f144b7e50d6a8439336510312d2f54beb01d" })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({
      name: null,
      address: "0x6440f144b7e50D6a8439336510312d2F54beB01D",
    })
  })

  it("rejects garbage input", async () => {
    const res = await run({ name: "not an ens name" })
    expect(res.statusCode).toBe(400)
  })
})
