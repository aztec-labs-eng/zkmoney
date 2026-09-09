import express, { type Express } from "express"
import { describe, expect, it } from "vitest"

import { GMAIL_READONLY_SCOPE, type InvoiceScannerConfig } from "../src/config.js"
import { GmailTokenService } from "../src/auth/GmailTokenService.js"
import { GoogleOAuthClient } from "../src/auth/googleOAuth.js"
import { PKCE_COOKIE } from "../src/auth/oauthState.js"
import { createAuthRouter } from "../src/auth/router.js"
import { fakeGoogle, type FakeGoogle } from "./harness/fakeGoogle.js"
import { MemoryTokenStore } from "./harness/memoryTokenStore.js"
import { testConfig } from "./harness/config.js"
import { withServer } from "./harness/withServer.js"

const GRANT: FakeGoogle["tokenResponses"][number] = {
  status: 200,
  body: {
    access_token: "at-1",
    refresh_token: "rt-1",
    expires_in: 3600,
    scope: GMAIL_READONLY_SCOPE,
  },
}

function harness(over: Partial<InvoiceScannerConfig> = {}) {
  const config = testConfig(over)
  const google = fakeGoogle([GRANT])
  const store = new MemoryTokenStore()
  const oauth = new GoogleOAuthClient(config.google, google.fetch)
  const tokens = new GmailTokenService(oauth, store)
  const app: Express = express()
  app.use(express.json())
  app.use("/auth", createAuthRouter({ config, oauth, tokens }))
  return { app, config, google, store }
}

/** Runs /google/start and hands back what the browser would carry into the callback. */
async function startFlowOver(base: string): Promise<{ state: string; cookie: string }> {
  const res = await fetch(`${base}/auth/google/start`, { redirect: "manual" })
  expect(res.status).toBe(302)
  const location = new URL(res.headers.get("location")!)
  const setCookie = res.headers.get("set-cookie")!
  return { state: location.searchParams.get("state")!, cookie: setCookie.split(";")[0]! }
}

describe("GET /auth/google/start", () => {
  it("redirects to Google asking for offline gmail.readonly with PKCE", async () => {
    const { app, config } = harness()
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/auth/google/start`, { redirect: "manual" })
      const url = new URL(res.headers.get("location")!)
      expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth")
      expect(url.searchParams.get("scope")).toBe(GMAIL_READONLY_SCOPE)
      expect(url.searchParams.get("access_type")).toBe("offline")
      expect(url.searchParams.get("prompt")).toBe("consent")
      expect(url.searchParams.get("response_type")).toBe("code")
      expect(url.searchParams.get("code_challenge_method")).toBe("S256")
      expect(url.searchParams.get("redirect_uri")).toBe(config.google.redirectUri)
      expect(url.searchParams.get("login_hint")).toBe(config.mailbox.address)
      expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/)
    })
  })

  it("marks the flow cookie Secure outside test mode", async () => {
    const { app } = harness({ IS_TEST_MODE: false })
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/auth/google/start`, {
        redirect: "manual",
        headers: { authorization: "Bearer admin-token" },
      })
      expect(res.headers.get("set-cookie")).toMatch(/Secure/)
    })
  })
})

describe("GET /auth/google/callback", () => {
  it("connects the mailbox and clears the flow cookie", async () => {
    const { app, store, google } = harness()
    await withServer(app, async (base) => {
      const { state, cookie } = await startFlowOver(base)
      const res = await fetch(
        `${base}/auth/google/callback?code=auth-code&state=${encodeURIComponent(state)}`,
        {
          headers: { cookie },
        },
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as Record<string, unknown>
      expect(body.status).toBe("connected")
      expect(JSON.stringify(body)).not.toContain("rt-1")
      expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${PKCE_COOKIE}=; Max-Age=0`))
      expect(store.rows.get("acme")?.refreshToken).toBe("rt-1")
      expect(google.tokenCalls[0]?.get("code")).toBe("auth-code")
    })
  })

  it("refuses a state with no matching flow cookie", async () => {
    const { app, google } = harness()
    await withServer(app, async (base) => {
      const { state } = await startFlowOver(base)
      const other = await startFlowOver(base)
      const res = await fetch(
        `${base}/auth/google/callback?code=c&state=${encodeURIComponent(state)}`,
        {
          headers: { cookie: other.cookie },
        },
      )
      expect(res.status).toBe(400)
      const bare = await fetch(
        `${base}/auth/google/callback?code=c&state=${encodeURIComponent(state)}`,
      )
      expect(bare.status).toBe(400)
      expect(google.tokenCalls.length).toBe(0)
    })
  })

  it("reports a refused consent without spending a code", async () => {
    const { app, google } = harness()
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/auth/google/callback?error=access_denied`)
      expect(res.status).toBe(400)
      expect(((await res.json()) as { reason: string }).reason).toBe("consent_refused")
      expect(google.tokenCalls.length).toBe(0)
    })
  })
})

describe("operator routes", () => {
  it("needs the admin bearer outside test mode", async () => {
    const { app } = harness({ IS_TEST_MODE: false })
    await withServer(app, async (base) => {
      expect((await fetch(`${base}/auth/status`)).status).toBe(401)
      expect(
        (await fetch(`${base}/auth/status`, { headers: { authorization: "Bearer wrong" } })).status,
      ).toBe(401)
      const ok = await fetch(`${base}/auth/status`, {
        headers: { authorization: "Bearer admin-token" },
      })
      expect(ok.status).toBe(200)
    })
  })

  it("lists connections without credential material, and revokes one", async () => {
    const { app, google } = harness()
    await withServer(app, async (base) => {
      const { state, cookie } = await startFlowOver(base)
      await fetch(`${base}/auth/google/callback?code=c&state=${encodeURIComponent(state)}`, {
        headers: { cookie },
      })

      const status = await (await fetch(`${base}/auth/status`)).text()
      expect(status).toContain("payables@acme.test")
      expect(status).not.toContain("rt-1")

      const revoked = await fetch(`${base}/auth/revoke`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tenant: "acme" }),
      })
      expect(revoked.status).toBe(200)
      expect(google.revokeCalls[0]?.get("token")).toBe("rt-1")
      expect(await (await fetch(`${base}/auth/status?tenant=acme`)).text()).toMatch(/revokedAt/)
    })
  })
})
