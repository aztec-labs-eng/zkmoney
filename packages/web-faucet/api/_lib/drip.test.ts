// Endpoint wiring smoke tests. Every case here fails before any RPC call, so
// the suite runs offline.

import { afterEach, describe, expect, it } from "vitest"
import { resetCooldowns } from "./cooldown.js"
import handler from "../drip.js"

type MockRes = {
  statusCode: number
  body: unknown
  headers: Record<string, unknown>
}

function run(req: Partial<Record<string, unknown>>): Promise<MockRes> {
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
  const baseReq = {
    method: "POST",
    headers: { "content-type": "application/json" },
    socket: { remoteAddress: "127.0.0.1" },
    body: {},
    ...req,
  }
  return (handler as unknown as (a: unknown, b: unknown) => Promise<MockRes>)(baseReq, res).then(
    () => out,
  )
}

describe("POST /api/drip", () => {
  afterEach(resetCooldowns)

  it("rejects non-POST", async () => {
    const res = await run({ method: "GET" })
    expect(res.statusCode).toBe(405)
  })

  it("rejects non-JSON content types (CSRF guard)", async () => {
    const res = await run({ headers: { "content-type": "application/x-www-form-urlencoded" } })
    expect(res.statusCode).toBe(415)
  })

  it("rejects unknown networks", async () => {
    const res = await run({ body: { network: "goerli", recipient: "0x" } })
    expect(res.statusCode).toBe(400)
  })

  it("requires a Google session for mainnet", async () => {
    const res = await run({
      body: { network: "mainnet", recipient: "0x6440f144b7e50D6a8439336510312d2F54beB01D" },
    })
    expect(res.statusCode).toBe(401)
    expect((res.body as { error: string }).error).toMatch(/sign in with google/i)
  })

  it("rejects an invalid recipient before doing anything else", async () => {
    const res = await run({ body: { network: "sepolia", recipient: "0x1234" } })
    expect(res.statusCode).toBe(400)
  })

  it("fails with a config error when the network key is unset", async () => {
    delete process.env.SEPOLIA_FAUCET_PRIVATE_KEY
    const res = await run({
      body: { network: "sepolia", recipient: "0x6440f144b7e50D6a8439336510312d2F54beB01D" },
    })
    expect(res.statusCode).toBe(500)
    expect((res.body as { error: string }).error).toContain("SEPOLIA_FAUCET_PRIVATE_KEY")
  })
})
