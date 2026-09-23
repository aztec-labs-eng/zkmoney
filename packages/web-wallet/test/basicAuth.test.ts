// @vitest-environment node
import { describe, expect, it } from "vitest"
import { BASIC_AUTH_COOKIE, gateBasicAuth } from "../basicAuth"

const env = { BASIC_AUTH_USER: "team", BASIC_AUTH_PASS: "s3cret" }
const header = (user: string, pass: string) => `Basic ${btoa(`${user}:${pass}`)}`

function issuedCookie(e: Record<string, string> = env): string {
  const { setCookie } = gateBasicAuth(
    { authorization: header(e.BASIC_AUTH_USER, e.BASIC_AUTH_PASS) },
    e,
  )
  return setCookie!.split(";")[0]
}

describe("gateBasicAuth", () => {
  it("is off when BASIC_AUTH_USER is unset or empty, whatever the request carries", () => {
    const headers = { authorization: header("team", "s3cret"), cookie: issuedCookie() }
    expect(gateBasicAuth({}, {})).toEqual({ verdict: "off" })
    expect(gateBasicAuth(headers, {})).toEqual({ verdict: "off" })
    expect(gateBasicAuth(headers, { BASIC_AUTH_USER: "" })).toEqual({ verdict: "off" })
  })

  it("issues the CDN's cookie on a header login", () => {
    const { verdict, setCookie } = gateBasicAuth({ authorization: header("team", "s3cret") }, env)
    expect(verdict).toBe("ok")
    expect(setCookie).toMatch(new RegExp(`^${BASIC_AUTH_COOKIE}=[0-9a-f]{64}; `))
    expect(setCookie).toContain("Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000")
    expect(setCookie).not.toContain("s3cret")
  })

  it("accepts the cookie alone, among other cookies, without reissuing it", () => {
    const cookie = `other=1; ${issuedCookie()}`
    expect(gateBasicAuth({ cookie }, env)).toEqual({ verdict: "ok" })
    expect(gateBasicAuth({ cookie, authorization: header("team", "s3cret") }, env)).toEqual({
      verdict: "ok",
    })
  })

  it("challenges with neither, wrong credentials, or a cookie from rotated credentials", () => {
    expect(gateBasicAuth({}, env)).toEqual({ verdict: "challenge" })
    expect(gateBasicAuth({ authorization: header("team", "wrong") }, env)).toEqual({
      verdict: "challenge",
    })
    const stale = issuedCookie({ BASIC_AUTH_USER: "team", BASIC_AUTH_PASS: "old" })
    expect(gateBasicAuth({ cookie: stale }, env)).toEqual({ verdict: "challenge" })
    expect(gateBasicAuth({ cookie: stale, authorization: header("team", "s3cret") }, env)).toEqual({
      verdict: "ok",
      setCookie: expect.stringContaining(issuedCookie()),
    })
  })
})
