// Quota endpoint wiring, in-memory cooldown path (no Redis env in tests).
// readSession is mocked; the policy and cooldown code run for real.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GoogleClaims } from "./auth.js"
import { resetCooldowns } from "./cooldown.js"

const state = vi.hoisted(() => ({ claims: null as unknown }))

vi.mock("./auth.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth.js")>()
  return { ...actual, readSession: async () => state.claims }
})

import dripHandler from "../drip.js"
import quotaHandler from "../quota.js"

type MockRes = { statusCode: number; body: unknown; headers: Record<string, unknown> }

function call(handler: unknown, body: Record<string, unknown>, ip = "127.0.0.1"): Promise<MockRes> {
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
  const req = {
    method: "POST",
    headers: { "content-type": "application/json" },
    socket: { remoteAddress: ip },
    body,
  }
  return (handler as (a: unknown, b: unknown) => Promise<unknown>)(req, res).then(() => out)
}

function claims(overrides: Partial<GoogleClaims>): GoogleClaims {
  return {
    sub: "google-account-id-1",
    email: "mike@zkpassport.id",
    emailVerified: true,
    expiresAt: 0,
    ...overrides,
  }
}

const RECIPIENT = "0x6440f144b7e50D6a8439336510312d2F54beB01D"

describe("POST /api/quota", () => {
  beforeEach(() => {
    process.env.ALLOWED_DOMAINS = "zkpassport.id"
  })
  afterEach(() => {
    delete process.env.ALLOWED_DOMAINS
    state.claims = null
    resetCooldowns()
  })

  it("requires a session and a whitelisted domain", async () => {
    state.claims = null
    expect((await call(quotaHandler, { network: "mainnet" })).statusCode).toBe(401)
    state.claims = claims({ email: "mike@evil.com" })
    expect((await call(quotaHandler, { network: "mainnet" })).statusCode).toBe(403)
  })

  it("rejects unknown networks", async () => {
    state.claims = claims({})
    expect((await call(quotaHandler, { network: "goerli" })).statusCode).toBe(400)
  })

  it("limits per Google account id: same sub blocked, different sub allowed", async () => {
    state.claims = claims({ sub: "sub-A" })
    const first = await call(quotaHandler, { network: "mainnet" })
    expect(first.statusCode).toBe(200)
    expect((first.body as { keys: string[] }).keys).toEqual(["mainnet:actor:sub-A"])

    const repeat = await call(quotaHandler, { network: "mainnet" })
    expect(repeat.statusCode).toBe(429)
    expect(Number(repeat.headers["Retry-After"])).toBeGreaterThan(0)

    state.claims = claims({ sub: "sub-B" })
    expect((await call(quotaHandler, { network: "mainnet" })).statusCode).toBe(200)
  })

  it("consumes the same window a real drip checks", async () => {
    state.claims = claims({ sub: "sub-A" })
    expect((await call(quotaHandler, { network: "mainnet" })).statusCode).toBe(200)
    const drip = await call(dripHandler, { network: "mainnet", recipient: RECIPIENT })
    expect(drip.statusCode).toBe(429)
  })

  it("optionally consumes the per-recipient key too", async () => {
    state.claims = claims({ sub: "sub-A" })
    const res = await call(quotaHandler, { network: "mainnet", recipient: RECIPIENT })
    expect(res.statusCode).toBe(200)
    expect((res.body as { keys: string[] }).keys).toContain(`mainnet:to:${RECIPIENT.toLowerCase()}`)

    // a different account is now blocked by the recipient key
    state.claims = claims({ sub: "sub-B" })
    const other = await call(quotaHandler, { network: "mainnet", recipient: RECIPIENT })
    expect(other.statusCode).toBe(429)
  })
})
