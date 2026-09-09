import { describe, expect, it } from "vitest"

import { HttpError } from "../src/httpError.js"
import {
  STATE_TTL_SECONDS,
  parseCookies,
  readFlowCookie,
  startFlow,
  verifyState,
} from "../src/auth/oauthState.js"

const SECRET = "state-secret"
const NOW = 1_700_000_000

describe("OAuth state + PKCE cookie", () => {
  it("carries the tenant through the redirect", () => {
    const flow = startFlow(SECRET, "acme", NOW)
    expect(verifyState(SECRET, flow.state, NOW).tenant).toBe("acme")
  })

  it("binds the cookie nonce to the state nonce", () => {
    const flow = startFlow(SECRET, "acme", NOW)
    expect(readFlowCookie(SECRET, flow.cookie).nonce).toBe(
      verifyState(SECRET, flow.state, NOW).nonce,
    )
  })

  it("derives the challenge from the verifier it kept", () => {
    const flow = startFlow(SECRET, "acme", NOW)
    expect(flow.codeChallenge).not.toBe(readFlowCookie(SECRET, flow.cookie).codeVerifier)
    expect(flow.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it("refuses another signer's state", () => {
    const flow = startFlow("other-secret", "acme", NOW)
    expect(() => verifyState(SECRET, flow.state, NOW)).toThrow(HttpError)
  })

  it("refuses an edited tenant", () => {
    const flow = startFlow(SECRET, "acme", NOW)
    const [body, mac] = flow.state.split(".")
    const swapped = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(body!, "base64url").toString()),
        tenant: "globex",
      }),
    ).toString("base64url")
    expect(() => verifyState(SECRET, `${swapped}.${mac}`, NOW)).toThrow(/signature/)
  })

  it("expires", () => {
    const flow = startFlow(SECRET, "acme", NOW)
    expect(() => verifyState(SECRET, flow.state, NOW + STATE_TTL_SECONDS + 1)).toThrow(/expired/)
  })

  it("reads one cookie out of a header", () => {
    expect(parseCookies("a=1; obsidion_scanner_flow=abc.def; b=2").obsidion_scanner_flow).toBe(
      "abc.def",
    )
    expect(parseCookies(undefined)).toEqual({})
  })
})
