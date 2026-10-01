import { afterEach, describe, expect, it, vi } from "vitest"
import { BASIC_AUTH_COOKIE } from "../lib/basicAuth"
import middleware from "../middleware"

const ORIGIN = "https://launch.staging.zk.money"

/** The wallet calls these routes cross-origin with no credentials, so they must pass the curtain. */
describe("basic-auth curtain", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("lets the wallet's admission check and claim report through, preflight included, and gates the rest", async () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    for (const path of ["/api/admission/verify", "/api/registration/claimed"]) {
      for (const method of ["OPTIONS", "POST"]) {
        const res = await middleware(new Request(`${ORIGIN}${path}`, { method }))
        expect(res?.status ?? 200, `${method} ${path}`).not.toBe(401)
      }
    }
    expect(
      (await middleware(new Request(`${ORIGIN}/api/registration/reservation`, { method: "POST" })))
        ?.status,
    ).toBe(401)
    expect((await middleware(new Request(`${ORIGIN}/api/admission/verify/other`)))?.status).toBe(
      401,
    )
    expect(
      (await middleware(new Request(`${ORIGIN}/api/dev/admission`, { method: "POST" })))?.status,
    ).toBe(401)
    expect((await middleware(new Request(`${ORIGIN}/`)))?.status).toBe(401)
  })

  it("lets the reminder emails' unsubscribe GET and one-click POST through, and nothing else there", async () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    const status = async (method: string, path: string) =>
      (await middleware(new Request(`${ORIGIN}${path}`, { method })))?.status ?? 200
    for (const method of ["GET", "POST"]) {
      expect(await status(method, "/api/reminders/unsubscribe?token=t"), method).not.toBe(401)
    }
    for (const method of ["HEAD", "OPTIONS", "PUT", "DELETE"]) {
      expect(await status(method, "/api/reminders/unsubscribe?token=t"), method).toBe(401)
    }
    for (const [method, path] of [
      ["GET", "/api/reminders"],
      ["POST", "/api/reminders"],
      ["GET", "/api/reminders/unsubscribe/"],
      ["POST", "/api/reminders/unsubscribe/x"],
      ["POST", "/api/auth/update-user"],
    ]) {
      expect(await status(method, path), `${method} ${path}`).toBe(401)
    }
  })

  it("remembers a header login with a cookie that then passes on its own", async () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    const login = await middleware(
      new Request(`${ORIGIN}/`, { headers: { authorization: `Basic ${btoa("user:pass")}` } }),
    )
    expect(login?.headers.get("x-middleware-next")).toBe("1")
    const setCookie = login?.headers.get("Set-Cookie") ?? ""
    expect(setCookie).toMatch(new RegExp(`^${BASIC_AUTH_COOKIE}=[0-9a-f]{64}; `))
    expect(setCookie).toContain("Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000")

    const cookie = `session=abc; ${setCookie.split(";")[0]}`
    for (const path of ["/", "/api/dev/admission", "/assets/index.js"]) {
      expect(
        await middleware(new Request(`${ORIGIN}${path}`, { headers: { cookie } })),
        path,
      ).toBeUndefined()
    }

    // A cookie minted under other credentials is refused.
    vi.stubEnv("BASIC_AUTH_PASS", "rotated")
    expect((await middleware(new Request(`${ORIGIN}/`, { headers: { cookie } })))?.status).toBe(401)
  })

  it("stays off, cookie and all, while BASIC_AUTH_USER is unset", async () => {
    const headerSets: Record<string, string>[] = [
      {},
      { authorization: `Basic ${btoa("user:pass")}` },
    ]
    for (const headers of headerSets) {
      expect(await middleware(new Request(`${ORIGIN}/`, { headers }))).toBeUndefined()
    }
  })

  it("the query-param hatch issues no cookie", async () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    expect(await middleware(new Request(`${ORIGIN}/?user=user&pass=pass`))).toBeUndefined()
  })
})
