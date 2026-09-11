import { afterEach, describe, expect, it } from "vitest"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { randomBytes } from "node:crypto"
import { EncryptJWT } from "jose"
import {
  Sessions,
  SESSION_COOKIE,
  TRANSACTION_COOKIE,
  localReturnPath,
} from "../src/auth/session.js"
import { createConsoleApp, type AuditEvent } from "../src/server.js"
import { ConsoleError } from "../src/sources/types.js"
import { errorReportsDescriptor } from "../src/sources/errorReports.js"
import type { Registry } from "../src/registry.js"
import { fixtureOrigin, googleFixture, memoryTransactions } from "./authFixture.js"

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  )
})
const cookie = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .find((value) => value.startsWith(name + "="))!
    .split(";")[0]
async function setup() {
  const fixture = await googleFixture()
  const key = randomBytes(32)
  const audit: AuditEvent[] = []
  let unavailable = false
  const registry: Registry = {
    async environments() {
      return ["staging", "production"].map((id) => ({
        id,
        label: id,
        availability: "ready",
        sources: [errorReportsDescriptor],
      }))
    },
    sources(environment) {
      if (!["staging", "production"].includes(environment)) throw new ConsoleError("not_found", 404)
      return [errorReportsDescriptor]
    },
    async use(environment, _source, operation) {
      if (environment === "staging" && unavailable) throw new ConsoleError("unavailable", 503)
      const record = {
        environment,
        sourceId: "error-reports",
        id: "1",
        timestamp: new Date().toISOString(),
        title: "Private title",
        message: "private diagnostics",
        context: null,
        platform: null,
        appVersion: null,
      }
      return operation({
        descriptor: errorReportsDescriptor,
        async list() {
          return {
            items: [record],
            asOf: record.timestamp,
            fetchedAt: record.timestamp,
            status: "complete",
          }
        },
        async get() {
          return record
        },
        async summarize() {
          return {
            environment,
            sourceId: "error-reports",
            submissions: "1",
            daily: [],
            contexts: [],
            asOf: record.timestamp,
            fetchedAt: record.timestamp,
            status: "complete",
          }
        },
      })
    },
  }
  const app = createConsoleApp({
    origin: fixtureOrigin,
    sessions: new Sessions(fixtureOrigin, [{ id: "test", key }]),
    login: fixture.login,
    registry,
    transactions: memoryTransactions(),
    audit: (entry) => audit.push(entry),
  })
  const server = app.listen(0, "127.0.0.1")
  servers.push(server)
  await new Promise<void>((done) => server.once("listening", done))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const request = (path: string, options?: RequestInit) =>
    fetch(base + path, { redirect: "manual", ...options })
  async function login(overrides = {}, forged = false) {
    const start = await request("/auth/google?returnTo=%2F%3Fenvironment%3Dproduction")
    const transaction = cookie(start, TRANSACTION_COOKIE)
    const callback = fixture.authorize(start.headers.get("location")!, overrides, forged)
    const response = await request(callback, { headers: { cookie: transaction } })
    return { response, transaction, callback }
  }
  return {
    request,
    login,
    audit,
    key,
    unavailable: () => {
      unavailable = true
    },
  }
}

describe("Google authentication over HTTP", () => {
  it.each([
    ["forged signature", {}, true],
    ["expired", { exp: 1 }, false],
    ["wrong issuer", { iss: "https://attacker.test" }, false],
    ["wrong audience", { aud: "other-client" }, false],
    ["missing hosted domain", { hd: null }, false],
    ["other Workspace", { hd: "other.com" }, false],
    ["domain case mismatch", { hd: "AZTEC-LABS.COM" }, false],
    ["unverified email", { email_verified: false }, false],
    ["string verified", { email_verified: "true" }, false],
    ["wrong nonce", { nonce: "wrong" }, false],
  ])("rejects %s", async (_name, overrides, forged) => {
    const fixture = await setup()
    const { response } = await fixture.login(overrides, forged)
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/?error=forbidden")
    expect(
      response.headers
        .getSetCookie()
        .some(
          (value) =>
            value.startsWith(SESSION_COOKIE + "=") && !value.includes("Expires=Thu, 01 Jan 1970"),
        ),
    ).toBe(false)
  })
  it("bounds session expiry by the ID token and rejects replay, tampering, cross-origin logout and unsafe redirects", async () => {
    const fixture = await setup()
    const exp = Math.floor(Date.now() / 1000) + 120
    const { response, transaction, callback } = await fixture.login({ exp })
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe("/?environment=production")
    const sessionCookie = cookie(response, SESSION_COOKIE)
    expect(
      response.headers.getSetCookie().find((value) => value.startsWith(SESSION_COOKIE + "=")),
    ).toMatch(/Max-Age=1(?:19|20);.*Path=\/;.*HttpOnly; Secure; SameSite=Lax/)
    const sessionResponse = await fixture.request("/api/v1/session", {
      headers: { cookie: sessionCookie },
    })
    const session = await sessionResponse.json()
    expect(session).toEqual({
      subject: "google-subject-123",
      expiresAt: new Date(exp * 1000).toISOString(),
      csrfToken: expect.any(String),
    })
    expect((await fixture.request(callback, { headers: { cookie: transaction } })).status).toBe(303)
    expect(
      (
        await fixture.request("/api/v1/session", {
          headers: { cookie: sessionCookie.slice(0, -4) + "AAAA" },
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await fixture.request("/auth/logout", {
          method: "POST",
          headers: {
            "cookie": sessionCookie,
            "origin": "https://other.test",
            "x-csrf-token": session.csrfToken,
          },
        })
      ).status,
    ).toBe(403)
    const logout = await fixture.request("/auth/logout", {
      method: "POST",
      headers: {
        "cookie": sessionCookie,
        "origin": fixtureOrigin,
        "x-csrf-token": session.csrfToken,
      },
    })
    expect(logout.status).toBe(204)
    expect(logout.headers.get("set-cookie")).toContain("Expires=Thu, 01 Jan 1970")
    expect((await fixture.request("/auth/google?returnTo=https://attacker.test")).status).toBe(400)
    const badState = await fixture.login()
    expect(
      (
        await fixture.request(badState.callback.replace(/state=.*/, "state=wrong"), {
          headers: { cookie: badState.transaction },
        })
      ).status,
    ).toBe(303)
  })
  it("rejects expired, overlong, wrong-audience and changed-policy encrypted sessions", async () => {
    const fixture = await setup()
    const now = Math.floor(Date.now() / 1000)
    for (const override of [
      { exp: now - 1 },
      { exp: now + 3601 },
      { aud: "wrong" },
      { hd: "other.com" },
      { idpExp: now - 1 },
    ]) {
      const token = await new EncryptJWT({
        sub: "subject",
        verified: true,
        hd: "aztec-labs.com",
        csrf: "x".repeat(43),
        idpExp: now + 3600,
        iss: fixtureOrigin,
        aud: fixtureOrigin + "/session",
        iat: now,
        exp: now + 3600,
        ...override,
      })
        .setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: "test" })
        .encrypt(fixture.key)
      expect(
        (
          await fixture.request("/api/v1/session", {
            headers: { cookie: SESSION_COOKIE + "=" + token },
          })
        ).status,
      ).toBe(401)
    }
  })
  it("preserves an existing session when a callback has no valid transaction", async () => {
    const fixture = await setup()
    const { response, transaction, callback } = await fixture.login()
    const sessionCookie = cookie(response, SESSION_COOKIE)
    for (const cookies of [sessionCookie, `${sessionCookie}; ${transaction}`]) {
      const failed = await fixture.request(callback.replace(/state=[^&]*/, "state=wrong"), {
        headers: { cookie: cookies },
      })
      expect(failed.status).toBe(303)
      expect(
        failed.headers.getSetCookie().some((value) => value.startsWith(SESSION_COOKIE + "=")),
      ).toBe(false)
      expect(cookie(failed, TRANSACTION_COOKIE)).toBe(TRANSACTION_COOKIE + "=")
      expect(
        (await fixture.request("/api/v1/session", { headers: { cookie: sessionCookie } })).status,
      ).toBe(200)
    }
  })
  it.each([
    { "content-type": "application/json; charset=latin1", "content-encoding": "identity" },
    { "content-type": "application/json", "content-encoding": "compress" },
    { "content-type": "application/json", "content-encoding": "gzip" },
    { "content-type": "application/json", "content-encoding": "deflate" },
  ])("rejects invalid JSON request formats as client errors: %j", async (format) => {
    const fixture = await setup()
    const { response } = await fixture.login()
    const sessionCookie = cookie(response, SESSION_COOKIE)
    const session = await (
      await fixture.request("/api/v1/session", {
        headers: { cookie: sessionCookie },
      })
    ).json()
    const result = await fixture.request(
      "/api/v1/environments/staging/sources/error-reports/search",
      {
        method: "POST",
        headers: {
          "cookie": sessionCookie,
          "origin": fixtureOrigin,
          "x-csrf-token": session.csrfToken,
          ...format,
        },
        body: JSON.stringify({ search: "private-search-text" }),
      },
    )
    expect(result.status).toBe(400)
    expect(await result.json()).toEqual({ error: "invalid_query" })
    expect(fixture.audit.at(-1)).toMatchObject({ action: "search", outcome: "invalid_query" })
    expect(JSON.stringify(fixture.audit)).not.toContain("private-search-text")
  })
  it("authenticates all routes, isolates environments, protects POST reads and audits only fixed fields", async () => {
    const fixture = await setup()
    const root = "/api/v1/environments/staging/sources/error-reports"
    for (const [method, path] of [
      ["GET", "/api/v1/session"],
      ["GET", "/api/v1/environments"],
      ["GET", "/api/v1/environments/staging/sources"],
      ["GET", root + "/records"],
      ["GET", root + "/records/1"],
      ["POST", root + "/search"],
      ["POST", root + "/summary"],
    ])
      expect((await fixture.request(path, { method })).status).toBe(401)
    const { response } = await fixture.login()
    const value = cookie(response, SESSION_COOKIE)
    const session = await (
      await fixture.request("/api/v1/session", { headers: { cookie: value } })
    ).json()
    const headers = {
      "cookie": value,
      "origin": fixtureOrigin,
      "x-csrf-token": session.csrfToken,
      "content-type": "application/json",
    }
    expect(
      (
        await fixture.request(root + "/search", {
          method: "POST",
          headers: { cookie: value },
          body: "{}",
        })
      ).status,
    ).toBe(403)
    expect(
      (await fixture.request(root + "/records?search=secret-diagnostic", { headers })).status,
    ).toBe(400)
    for (const env of ["staging", "production"]) {
      const read = await fixture.request(root.replace("staging", env) + "/search", {
        method: "POST",
        headers,
        body: JSON.stringify({ search: "secret-diagnostic" }),
      })
      expect((await read.json()).items[0].environment).toBe(env)
      expect(read.headers.get("cache-control")).toBe("no-store")
      expect(read.headers.get("referrer-policy")).toBe("no-referrer")
      expect(read.headers.get("content-security-policy")).toContain("frame-ancestors 'none'")
    }
    expect(
      (await fixture.request(root.replace("staging", "unknown") + "/records", { headers })).status,
    ).toBe(404)
    expect(
      (await fixture.request(root.replace("error-reports", "unknown") + "/records", { headers }))
        .status,
    ).toBe(404)
    fixture.unavailable()
    expect((await fixture.request(root + "/records", { headers })).status).toBe(503)
    expect(
      (await fixture.request(root.replace("staging", "production") + "/records", { headers }))
        .status,
    ).toBe(200)
    const serialized = JSON.stringify(fixture.audit)
    expect(serialized).not.toMatch(
      /secret-diagnostic|private diagnostics|discard-me|csrf|cookie|fixture-secret/,
    )
    expect(
      fixture.audit.some(
        (event) =>
          event.viewer === "google-subject-123" &&
          event.environment === "production" &&
          event.action === "search",
      ),
    ).toBe(true)
  })
})
it.each([
  "//evil.test",
  "/\\evil.test",
  "/%2fevil.test",
  "/%5cevil.test",
  "/auth/google",
  "/Auth/google",
  "/AUTH/google/callback",
  "/\nevil",
  "https://evil.test",
])("rejects unsafe local return URL %s", (value) => expect(() => localReturnPath(value)).toThrow())

it("requests only identity scopes and rejects an incorrect PKCE verifier", async () => {
  const fixture = await googleFixture()
  const started = await fixture.login.begin("/")
  expect(started.url.searchParams.get("scope")).toBe("openid email")
  expect(started.url.searchParams.has("access_type")).toBe(false)
  expect(started.url.searchParams.get("code_challenge_method")).toBe("S256")
  const callback = fixture.authorize(started.url.toString())
  await expect(
    fixture.login.complete(new URL(callback, fixtureOrigin), {
      ...started.transaction,
      verifier: "a".repeat(43),
    }),
  ).rejects.toThrow("forbidden")
})
