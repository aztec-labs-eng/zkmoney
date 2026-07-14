// Login endpoint wiring: canonical-host bounce and redirect URI construction.
// All offline; Google is never contacted.

import { afterEach, beforeEach, describe, expect, it } from "vitest"
import handler from "../auth/login.js"

type MockRes = {
  statusCode: number
  redirectedTo: string | null
  headers: Record<string, unknown>
}

function run(headers: Record<string, string>, method = "GET"): Promise<MockRes> {
  const out: MockRes = { statusCode: 0, redirectedTo: null, headers: {} }
  const res = {
    setHeader(name: string, value: unknown) {
      out.headers[name] = value
      return res
    },
    status(code: number) {
      out.statusCode = code
      return res
    },
    json() {
      return res
    },
    redirect(status: number, url: string) {
      out.statusCode = status
      out.redirectedTo = url
      return res
    },
  }
  const req = { method, headers }
  return (handler as unknown as (a: unknown, b: unknown) => Promise<unknown>)(req, res).then(
    () => out,
  )
}

describe("GET /api/auth/login", () => {
  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = "test-client"
  })
  afterEach(() => {
    delete process.env.GOOGLE_CLIENT_ID
    delete process.env.PUBLIC_BASE_URL
  })

  it("bounces sign-in from a non-canonical host to the canonical one", async () => {
    process.env.PUBLIC_BASE_URL = "https://faucet.zk.money"
    const res = await run({ host: "obsidion-faucet-abc123-team.vercel.app" })
    expect(res.statusCode).toBe(302)
    expect(res.redirectedTo).toBe("https://faucet.zk.money/api/auth/login")
  })

  it("proceeds to Google on the canonical host with the canonical redirect URI", async () => {
    process.env.PUBLIC_BASE_URL = "https://faucet.zk.money"
    const res = await run({ "host": "faucet.zk.money", "x-forwarded-proto": "https" })
    expect(res.statusCode).toBe(302)
    const url = new URL(res.redirectedTo ?? "")
    expect(url.origin).toBe("https://accounts.google.com")
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://faucet.zk.money/auth/google/callback",
    )
    expect(String(res.headers["Set-Cookie"])).toContain("faucet_oauth_state=")
  })

  it("derives the redirect URI from the request host when PUBLIC_BASE_URL is unset", async () => {
    const res = await run({ "host": "localhost:5173", "x-forwarded-proto": "http" })
    const url = new URL(res.redirectedTo ?? "")
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:5173/auth/google/callback")
  })

  it("redirects with not_configured when the client id is missing", async () => {
    delete process.env.GOOGLE_CLIENT_ID
    const res = await run({ host: "localhost:5173" })
    expect(res.redirectedTo).toBe("/?auth_error=not_configured")
  })
})
