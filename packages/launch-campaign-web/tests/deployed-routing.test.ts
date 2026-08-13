// Deployed-runtime routing: every /api path must land in the backend (Nitro
// API 404 for unknown routes), never in the Vite SPA. The simulated suite
// drives the real Vercel entry (api/index.ts) over HTTP, in both URL shapes
// the platform can produce: the original URL, and the /api/index rewrite
// destination that restoreOriginalUrl has to undo. The live suite runs the
// same expectations against an actual deployment:
//   DEPLOYED_URL=https://... [DEPLOYED_BASIC_AUTH=user:pass] pnpm test
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import handler, { restoreOriginalUrl } from "../api/index"
import { TEST_SECRET } from "./helpers"

function expectBackendResponse(res: Response, body: string): void {
  expect(res.headers.get("content-type") ?? "").not.toContain("text/html")
  expect(body).not.toContain("<!doctype html>")
  expect(body).not.toContain('<div id="root">')
}

function runRoutingExpectations(request: (path: string, init?: RequestInit) => Promise<Response>) {
  it("GET /api/auth/get-session reaches Better Auth", async () => {
    const res = await request("/api/auth/get-session")
    expect(res.status).toBe(200)
    const body = await res.text()
    expectBackendResponse(res, body)
    expect(JSON.parse(body)).toBeNull()
  })

  it("GET /api/auth/callback/twitter keeps its query string and reaches Better Auth", async () => {
    const res = await request("/api/auth/callback/twitter?state=bogus-state&code=bogus-code", {
      redirect: "manual",
    })
    // Bogus state: better-auth answers with its error redirect, proving the
    // path AND query survived routing (a dropped query would 404 or 500).
    expect(res.status).toBe(302)
    expect(res.headers.get("location") ?? "").toContain("error")
    expectBackendResponse(res, await res.text())
  })

  it("GET /api/invites/test-token parses the dynamic segment (unknown invite)", async () => {
    const res = await request("/api/invites/test-token")
    expect(res.status).toBe(404)
    const body = await res.text()
    expectBackendResponse(res, body)
    expect(body).toContain("Unknown invite")
  })

  it("POST /api/actions/test-action routes the dynamic segment behind auth", async () => {
    const res = await request("/api/actions/test-action", { method: "POST" })
    expect(res.status).toBe(401)
    expectBackendResponse(res, await res.text())
  })

  it("GET /invite/<unknown> redirects to the site without tracking", async () => {
    const res = await request("/invite/test-token", { redirect: "manual" })
    expect(res.status).toBe(302)
    expect(res.headers.get("location")).toBeTruthy()
  })

  it("unknown /api routes get the API 404, not the SPA", async () => {
    const res = await request("/api/definitely-not-a-route")
    expect(res.status).toBe(404)
    const body = await res.text()
    expectBackendResponse(res, body)
    expect(res.headers.get("content-type") ?? "").toContain("json")
  })
}

describe("deployed runtime (simulated Vercel launcher)", () => {
  let server: Server
  let base: string

  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", TEST_SECRET)
    vi.stubEnv("X_CLIENT_ID", "test-x-client-id")
    vi.stubEnv("X_CLIENT_SECRET", "test-x-client-secret")
    vi.stubEnv("SQLITE_PATH", ":memory:")
    vi.stubEnv("DATABASE_URL", "")
    vi.stubEnv("VERCEL", "")
    server = createServer((req, res) => {
      void handler(req, res)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await new Promise((resolve) => server.close(resolve))
  })

  describe("original URLs", () => {
    runRoutingExpectations((path, init) => fetch(`${base}${path}`, init))
  })

  describe("rewrite-destination URLs (/api/index?apiPath=...)", () => {
    runRoutingExpectations((path, init) => {
      const url = new URL(`${base}${path}`)
      // Mirror vercel.json: /invite/:code rewrites to apiPath=invite-visit/:code.
      url.searchParams.set(
        "apiPath",
        url.pathname.startsWith("/invite/")
          ? url.pathname.replace(/^\/invite\//, "invite-visit/")
          : url.pathname.replace(/^\/api\/?/, ""),
      )
      url.pathname = "/api/index"
      return fetch(url, init)
    })
  })

  it("restores the path from x-now-route-matches when the query param is absent", async () => {
    const viaNamed = await fetch(`${base}/api/index`, {
      headers: { "x-now-route-matches": "apiPath=auth%2Fget-session" },
    })
    expect(viaNamed.status).toBe(200)
    expect(await viaNamed.json()).toBeNull()
    const viaIndexed = await fetch(`${base}/api/index`, {
      headers: { "x-now-route-matches": "1=invites%2Ftest-token" },
    })
    expect(viaIndexed.status).toBe(404)
    expect(await viaIndexed.text()).toContain("Unknown invite")
  })

  it("a literal /api/index request without match info falls through to the API 404", async () => {
    const res = await fetch(`${base}/api/index`)
    expect(res.status).toBe(404)
  })
})

describe("restoreOriginalUrl", () => {
  it("rebuilds pathname and keeps the remaining query string", () => {
    const req = { url: "/api/index?state=abc&code=def&apiPath=auth%2Fcallback%2Ftwitter", headers: {} }
    restoreOriginalUrl(req)
    expect(req.url).toBe("/api/auth/callback/twitter?state=abc&code=def")
  })

  it("leaves original URLs untouched", () => {
    for (const url of [
      "/api/auth/get-session",
      "/api/invites/test-token?foo=bar",
      "/api/me",
    ]) {
      const req = { url, headers: {} }
      restoreOriginalUrl(req)
      expect(req.url).toBe(url)
    }
  })
})

const deployedUrl = process.env.DEPLOYED_URL?.replace(/\/$/, "")
describe.skipIf(!deployedUrl)("deployed runtime (live)", () => {
  const basicAuth = process.env.DEPLOYED_BASIC_AUTH
  const headers: Record<string, string> = basicAuth
    ? { authorization: `Basic ${Buffer.from(basicAuth).toString("base64")}` }
    : {}
  runRoutingExpectations((path, init) =>
    fetch(`${deployedUrl}${path}`, { ...init, headers: { ...headers, ...init?.headers } }),
  )
})
