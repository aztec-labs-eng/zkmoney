import { describe, expect, it } from "vitest"
import { checkBasicAuth } from "./basicAuth.js"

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
