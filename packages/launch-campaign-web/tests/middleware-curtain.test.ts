import { afterEach, describe, expect, it, vi } from "vitest"
import middleware from "../middleware"

const ORIGIN = "https://launch.staging.zk.money"

/** The wallet calls this route cross-origin with no credentials, so it must pass the curtain. */
describe("basic-auth curtain", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("lets the wallet's admission check through, preflight included, and gates the rest", () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    for (const path of ["/api/admission/verify", "/api/session/challenge"]) {
      for (const method of ["OPTIONS", "POST"]) {
        const res = middleware(new Request(`${ORIGIN}${path}`, { method }))
        expect(res?.status ?? 200, `${method} ${path}`).not.toBe(401)
      }
    }
    expect(middleware(new Request(`${ORIGIN}/api/admission/verify/other`))?.status).toBe(401)
    expect(middleware(new Request(`${ORIGIN}/api/session/challenge/other`))?.status).toBe(401)
    expect(middleware(new Request(`${ORIGIN}/api/session`))?.status).toBe(401)
    expect(middleware(new Request(`${ORIGIN}/api/dev/admission`, { method: "POST" }))?.status).toBe(
      401,
    )
    expect(middleware(new Request(`${ORIGIN}/`))?.status).toBe(401)
  })
})
