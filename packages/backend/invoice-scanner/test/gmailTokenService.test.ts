import { describe, expect, it } from "vitest"

import { GMAIL_READONLY_SCOPE } from "../src/config.js"
import { GmailTokenService } from "../src/auth/GmailTokenService.js"
import { GoogleOAuthClient } from "../src/auth/googleOAuth.js"
import { HttpError } from "../src/httpError.js"
import { fakeGoogle, type FakeGoogle } from "./harness/fakeGoogle.js"
import { MemoryTokenStore } from "./harness/memoryTokenStore.js"
import { testConfig } from "./harness/config.js"

const GRANT: FakeGoogle["tokenResponses"][number] = {
  status: 200,
  body: {
    access_token: "at-1",
    refresh_token: "rt-1",
    expires_in: 3600,
    scope: GMAIL_READONLY_SCOPE,
  },
}

function harness(responses: FakeGoogle["tokenResponses"] = [GRANT]) {
  const google = fakeGoogle([...responses])
  const store = new MemoryTokenStore()
  const config = testConfig()
  const tokens = new GmailTokenService(new GoogleOAuthClient(config.google, google.fetch), store)
  return { google, store, tokens }
}

const connect = (tokens: GmailTokenService) =>
  tokens.connect({
    tenant: "acme",
    mailbox: "payables@acme.test",
    code: "code",
    codeVerifier: "verifier",
  })

describe("connect", () => {
  it("stores the refresh token and reports the connection", async () => {
    const { tokens, store, google } = harness()
    const summary = await connect(tokens)
    expect(summary.mailbox).toBe("payables@acme.test")
    expect(store.rows.get("acme")?.refreshToken).toBe("rt-1")
    expect(google.tokenCalls[0]?.get("grant_type")).toBe("authorization_code")
    expect(google.tokenCalls[0]?.get("code_verifier")).toBe("verifier")
  })

  it("refuses a consent that withheld gmail.readonly", async () => {
    const { tokens } = harness([{ status: 200, body: { ...GRANT.body, scope: "openid" } }])
    await expect(connect(tokens)).rejects.toThrow(/gmail.readonly/)
  })

  it("refuses a consent that returned no refresh token", async () => {
    const { tokens } = harness([
      {
        status: 200,
        body: { access_token: "at-1", expires_in: 3600, scope: GMAIL_READONLY_SCOPE },
      },
    ])
    await expect(connect(tokens)).rejects.toThrow(/no refresh token/)
  })
})

describe("accessToken", () => {
  it("serves the connect token from cache, then refreshes once expiry is near", async () => {
    const { tokens, google } = harness([
      { status: 200, body: { ...GRANT.body, expires_in: 60 } },
      {
        status: 200,
        body: { access_token: "at-2", expires_in: 3600, scope: GMAIL_READONLY_SCOPE },
      },
    ])
    await connect(tokens)
    // expires_in 60 sits inside the refresh skew, so the cached token is already too old to use.
    expect(await tokens.accessToken("acme")).toBe("at-2")
    expect(google.tokenCalls.at(-1)?.get("grant_type")).toBe("refresh_token")
    expect(await tokens.accessToken("acme")).toBe("at-2")
    expect(google.tokenCalls.length).toBe(2)
  })

  it("refreshes once for concurrent callers", async () => {
    const { tokens, google } = harness([
      { status: 200, body: { ...GRANT.body, expires_in: 1 } },
      {
        status: 200,
        body: { access_token: "at-2", expires_in: 3600, scope: GMAIL_READONLY_SCOPE },
      },
    ])
    await connect(tokens)
    const both = await Promise.all([tokens.accessToken("acme"), tokens.accessToken("acme")])
    expect(both).toEqual(["at-2", "at-2"])
    expect(google.tokenCalls.filter((c) => c.get("grant_type") === "refresh_token").length).toBe(1)
  })

  it("refuses a tenant that never connected", async () => {
    const { tokens } = harness()
    await expect(tokens.accessToken("globex")).rejects.toMatchObject({ status: 401 })
  })

  it("drops the credential when Google says the grant is dead", async () => {
    const { tokens, store } = harness([
      { status: 200, body: { ...GRANT.body, expires_in: 1 } },
      {
        status: 400,
        body: { error: "invalid_grant", error_description: "Token has been expired or revoked." },
      },
    ])
    await connect(tokens)
    await expect(tokens.accessToken("acme")).rejects.toThrow(HttpError)
    expect(await store.get("acme")).toBeNull()
    expect((await store.summary("acme"))?.revokedReason).toMatch(/invalid_grant/)
  })
})

describe("revoke", () => {
  it("revokes at Google before forgetting locally", async () => {
    const { tokens, store, google } = harness()
    await connect(tokens)
    await tokens.revoke("acme")
    expect(google.revokeCalls[0]?.get("token")).toBe("rt-1")
    expect(await store.get("acme")).toBeNull()
    expect((await store.summary("acme"))?.revokedAt).toBeInstanceOf(Date)
  })

  it("404s a tenant with nothing to revoke", async () => {
    const { tokens } = harness()
    await expect(tokens.revoke("acme")).rejects.toMatchObject({ status: 404 })
  })
})
