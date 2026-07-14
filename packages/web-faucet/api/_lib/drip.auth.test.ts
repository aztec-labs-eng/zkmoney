// Proves the domain whitelist is enforced by the drip API itself, not just the
// UI: a verified Google session outside ALLOWED_DOMAINS gets 403 from the
// endpoint. Only readSession is mocked (a real Google JWT needs Google's keys);
// the policy checks run for real. All cases fail before any RPC call.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GoogleClaims } from "./auth.js"
import { resetCooldowns } from "./cooldown.js"

const state = vi.hoisted(() => ({ claims: null as unknown }))

vi.mock("./auth.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth.js")>()
  return { ...actual, readSession: async () => state.claims }
})

import handler from "../drip.js"

type MockRes = { statusCode: number; body: unknown }

function drip(): Promise<MockRes> {
  const out: MockRes = { statusCode: 0, body: undefined }
  const res = {
    setHeader() {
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
    socket: { remoteAddress: "127.0.0.1" },
    body: { network: "mainnet", recipient: "0x6440f144b7e50D6a8439336510312d2F54beB01D" },
  }
  return (handler as unknown as (a: unknown, b: unknown) => Promise<unknown>)(req, res).then(
    () => out,
  )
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

describe("POST /api/drip server-side whitelist enforcement", () => {
  beforeEach(() => {
    process.env.ALLOWED_DOMAINS = "zkpassport.id"
  })
  afterEach(() => {
    delete process.env.ALLOWED_DOMAINS
    state.claims = null
    resetCooldowns()
  })

  it("403s a verified session whose domain is not whitelisted", async () => {
    state.claims = claims({ email: "mike@evil.com" })
    const res = await drip()
    expect(res.statusCode).toBe(403)
    expect((res.body as { error: string }).error).toMatch(/not in an allowed domain/)
  })

  it("403s an unverified email even on a whitelisted domain", async () => {
    state.claims = claims({ emailVerified: false })
    const res = await drip()
    expect(res.statusCode).toBe(403)
    expect((res.body as { error: string }).error).toMatch(/not verified/)
  })

  it("fails closed when ALLOWED_DOMAINS is unset", async () => {
    delete process.env.ALLOWED_DOMAINS
    state.claims = claims({})
    const res = await drip()
    expect(res.statusCode).toBe(500)
    expect((res.body as { error: string }).error).toContain("ALLOWED_DOMAINS")
  })

  it("passes the gate for a whitelisted verified session (next failure is the signing key)", async () => {
    delete process.env.MAINNET_FAUCET_PRIVATE_KEY
    state.claims = claims({})
    const res = await drip()
    expect(res.statusCode).toBe(500)
    expect((res.body as { error: string }).error).toContain("MAINNET_FAUCET_PRIVATE_KEY")
  })

  it("consumes the per-account cooldown on the attempt even when the send fails", async () => {
    delete process.env.MAINNET_FAUCET_PRIVATE_KEY
    state.claims = claims({})
    const first = await drip()
    const second = await drip()
    expect(first.statusCode).toBe(500)
    expect(second.statusCode).toBe(429)
    expect((second.body as { error: string }).error).toMatch(/wait/i)
  })
})
