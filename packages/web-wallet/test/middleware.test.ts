/**
 * The site gate's one exception. X redirects the sign-in popup straight from x.com, so the callback
 * request carries no credentials the gate accepts; challenging it strands the opener, which has no
 * way to tell a callback that never loaded from a user still deciding on the consent screen.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import middleware from "../middleware"
import { X_CALLBACK_PATH, X_RELAY_RESULT_KEY } from "@/features/onboarding/xAuthCallbackPage"

const ORIGIN = "https://zkmoney-web-wallet.vercel.app"
const CREDENTIALS = `Basic ${btoa("gate-user:gate-pass")}`

const get = (path: string, authorization?: string) =>
  middleware(new Request(`${ORIGIN}${path}`, authorization ? { headers: { authorization } } : {}))

describe("web-wallet site gate", () => {
  beforeEach(() => {
    process.env.BASIC_AUTH_USER = "gate-user"
    process.env.BASIC_AUTH_PASS = "gate-pass"
  })
  afterEach(() => {
    delete process.env.BASIC_AUTH_USER
    delete process.env.BASIC_AUTH_PASS
  })

  it("challenges an uncredentialed request for the app", () => {
    const response = get("/")
    expect(response?.status).toBe(401)
    expect(response?.headers.get("WWW-Authenticate")).toContain("Basic")
  })

  it("serves the relay for the X callback instead of challenging it", async () => {
    const response = get(`${X_CALLBACK_PATH}?code=abc&state=xyz`)
    expect(response?.status).toBe(200)
    expect(response?.headers.get("Content-Type")).toContain("text/html")
    // The relay only helps if it can run without the assets the gate is still holding.
    const body = await response!.text()
    expect(body).toContain(X_RELAY_RESULT_KEY)
    expect(body).not.toMatch(/<script[^>]+src=/i)
  })

  it("leaves the callback to the SPA route once credentials are present", () => {
    expect(get(`${X_CALLBACK_PATH}?code=abc`, CREDENTIALS)).toBeUndefined()
  })

  it("does not widen the exception to neighbouring paths", () => {
    expect(get("/auth/x/callback-other")?.status).toBe(401)
    expect(get("/auth/x")?.status).toBe(401)
    expect(get("/assets/index-abc123.js")?.status).toBe(401)
  })

  it("stays off entirely when no gate user is configured", () => {
    delete process.env.BASIC_AUTH_USER
    expect(get("/")).toBeUndefined()
    expect(get(X_CALLBACK_PATH)).toBeUndefined()
  })
})
