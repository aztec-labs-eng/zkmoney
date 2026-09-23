import { describe, expect, it } from "vitest"
import { BASIC_AUTH_COOKIE, checkBasicAuth, gateBasicAuth } from "./basicAuth.js"

function header(user: string, pass: string): string {
  return `Basic ${btoa(`${user}:${pass}`)}`
}

describe("checkBasicAuth", () => {
  it("is off when BASIC_AUTH_USER is unset or empty", () => {
    expect(checkBasicAuth(null, {})).toBe("off")
    expect(checkBasicAuth(null, { BASIC_AUTH_USER: "" })).toBe("off")
    expect(checkBasicAuth(header("a", "b"), {})).toBe("off")
  })

  const env = { BASIC_AUTH_USER: "team", BASIC_AUTH_PASS: "s3cret" }

  it("accepts correct credentials", () => {
    expect(checkBasicAuth(header("team", "s3cret"), env)).toBe("ok")
  })

  it("challenges missing or wrong credentials", () => {
    expect(checkBasicAuth(null, env)).toBe("challenge")
    expect(checkBasicAuth("", env)).toBe("challenge")
    expect(checkBasicAuth(header("team", "wrong"), env)).toBe("challenge")
    expect(checkBasicAuth(header("wrong", "s3cret"), env)).toBe("challenge")
    expect(checkBasicAuth("Basic not-base64!!!", env)).toBe("challenge")
    expect(checkBasicAuth(`Basic ${btoa("no-colon")}`, env)).toBe("challenge")
    expect(checkBasicAuth("Bearer abc", env)).toBe("challenge")
  })

  it("splits on the first colon so passwords may contain colons", () => {
    const colonEnv = { BASIC_AUTH_USER: "team", BASIC_AUTH_PASS: "pa:ss" }
    expect(checkBasicAuth(header("team", "pa:ss"), colonEnv)).toBe("ok")
  })

  it("treats unset BASIC_AUTH_PASS as an empty password", () => {
    expect(checkBasicAuth(header("team", ""), { BASIC_AUTH_USER: "team" })).toBe("ok")
    expect(checkBasicAuth(header("team", "x"), { BASIC_AUTH_USER: "team" })).toBe("challenge")
  })
})

describe("gateBasicAuth", () => {
  const env = { BASIC_AUTH_USER: "team", BASIC_AUTH_PASS: "s3cret" }

  async function issuedCookie(e: Record<string, string> = env): Promise<string> {
    const { setCookie } = await gateBasicAuth(
      { authorization: header(e.BASIC_AUTH_USER, e.BASIC_AUTH_PASS) },
      e,
    )
    return setCookie!.split(";")[0]
  }

  it("is off when BASIC_AUTH_USER is unset", async () => {
    expect(await gateBasicAuth({}, {})).toEqual({ verdict: "off" })
  })

  it("issues a long-lived cookie on a header login", async () => {
    const { verdict, setCookie } = await gateBasicAuth(
      { authorization: header("team", "s3cret") },
      env,
    )
    expect(verdict).toBe("ok")
    expect(setCookie).toMatch(new RegExp(`^${BASIC_AUTH_COOKIE}=[0-9a-f]{64}; `))
    expect(setCookie).toContain("HttpOnly")
    expect(setCookie).toContain("Max-Age=31536000")
    expect(setCookie).not.toContain("s3cret")
  })

  it("accepts the cookie alone, among other cookies, without reissuing it", async () => {
    const cookie = `faucet_session=abc; ${await issuedCookie()}`
    expect(await gateBasicAuth({ cookie }, env)).toEqual({ verdict: "ok" })
    expect(await gateBasicAuth({ cookie, authorization: header("team", "s3cret") }, env)).toEqual({
      verdict: "ok",
    })
  })

  it("challenges with neither, or with wrong credentials", async () => {
    expect(await gateBasicAuth({}, env)).toEqual({ verdict: "challenge" })
    expect(await gateBasicAuth({ authorization: header("team", "wrong") }, env)).toEqual({
      verdict: "challenge",
    })
    expect(await gateBasicAuth({ cookie: `${BASIC_AUTH_COOKIE}=deadbeef` }, env)).toEqual({
      verdict: "challenge",
    })
  })

  it("rejects a cookie issued under rotated credentials, and reissues on a fresh login", async () => {
    const stale = await issuedCookie({ BASIC_AUTH_USER: "team", BASIC_AUTH_PASS: "old" })
    expect(await gateBasicAuth({ cookie: stale }, env)).toEqual({ verdict: "challenge" })
    const relogin = await gateBasicAuth(
      { cookie: stale, authorization: header("team", "s3cret") },
      env,
    )
    expect(relogin.verdict).toBe("ok")
    expect(relogin.setCookie?.split(";")[0]).toBe(await issuedCookie())
  })
})
