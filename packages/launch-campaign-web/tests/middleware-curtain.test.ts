import { afterEach, describe, expect, it, vi } from "vitest"
import middleware from "../middleware"

const ORIGIN = "https://launch.staging.zk.money"

/** The wallet calls these routes cross-origin with no credentials, so they must pass the curtain. */
describe("basic-auth curtain", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("lets the wallet's admission check and claim report through, preflight included, and gates the rest", () => {
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")
    for (const path of ["/api/admission/verify", "/api/registration/claimed"]) {
      for (const method of ["OPTIONS", "POST"]) {
        const res = middleware(new Request(`${ORIGIN}${path}`, { method }))
        expect(res?.status ?? 200, `${method} ${path}`).not.toBe(401)
      }
    }
    expect(middleware(new Request(`${ORIGIN}/api/admission/verify/other`))?.status).toBe(401)
    expect(
      middleware(new Request(`${ORIGIN}/api/registration/reservation`, { method: "POST" }))?.status,
    ).toBe(401)
    expect(middleware(new Request(`${ORIGIN}/api/dev/admission`, { method: "POST" }))?.status).toBe(
      401,
    )
    expect(middleware(new Request(`${ORIGIN}/`))?.status).toBe(401)
  })
})
