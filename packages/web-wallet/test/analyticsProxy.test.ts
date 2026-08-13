import { afterEach, describe, expect, it, vi } from "vitest"

import { ANALYTICS_PREFIX, INGEST_KEY_HEADER, proxyAnalytics } from "../analyticsProxy.js"

const ENV = { ANALYTICS_UPSTREAM: "https://analytics.test", ANALYTICS_INGEST_KEY: "k".repeat(32) }

const post = (path: string, init: RequestInit = {}) =>
  new Request(`https://wallet.test${path}`, { method: "POST", body: "{}", ...init })

afterEach(() => vi.unstubAllGlobals())

function stubUpstream(status = 204) {
  const fetchMock = vi.fn(async () => new Response(null, { status }))
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

describe("proxyAnalytics", () => {
  it("ignores paths outside the prefix, so normal routing still happens", async () => {
    await expect(proxyAnalytics(post("/svc/enclave/rpc"), ENV)).resolves.toBeUndefined()
    await expect(proxyAnalytics(post("/events"), ENV)).resolves.toBeUndefined()
  })

  it("404s inside the prefix when unconfigured, rather than falling through to the SPA", async () => {
    const res = await proxyAnalytics(post(`${ANALYTICS_PREFIX}/events`), {})
    expect(res?.status).toBe(404)
  })

  it("serves only the three ingest routes, by POST", async () => {
    stubUpstream()
    expect((await proxyAnalytics(post(`${ANALYTICS_PREFIX}/health`), ENV))?.status).toBe(404)
    expect((await proxyAnalytics(post(`${ANALYTICS_PREFIX}/`), ENV))?.status).toBe(404)
    const get = new Request(`https://wallet.test${ANALYTICS_PREFIX}/events`)
    expect((await proxyAnalytics(get, ENV))?.status).toBe(404)
  })

  it("attaches the key and drops everything identifying", async () => {
    const fetchMock = stubUpstream()
    const req = post(`${ANALYTICS_PREFIX}/events`, {
      headers: {
        "authorization": "Basic c2VjcmV0",
        "cookie": "session=1",
        "user-agent": "Mozilla/5.0",
        "x-vercel-forwarded-for": "203.0.113.7",
      },
    })
    const res = await proxyAnalytics(req, ENV)

    expect(res?.status).toBe(204)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("https://analytics.test/events")
    const headers = new Headers(init.headers)
    expect(headers.get(INGEST_KEY_HEADER)).toBe(ENV.ANALYTICS_INGEST_KEY)
    expect(headers.get("user-agent")).toBe("Mozilla/5.0")
    expect(headers.get("authorization")).toBeNull()
    expect(headers.get("cookie")).toBeNull()
    // The viewer's address stops here.
    expect(headers.get("x-vercel-forwarded-for")).toBeNull()
    expect(headers.get("x-ingest-client-ip")).toBeNull()
  })

  it("normalizes a trailing slash on the configured upstream", async () => {
    const fetchMock = stubUpstream()
    await proxyAnalytics(post(`${ANALYTICS_PREFIX}/events`), {
      ...ENV,
      ANALYTICS_UPSTREAM: `${ENV.ANALYTICS_UPSTREAM}/`,
    })

    expect(fetchMock).toHaveBeenCalledWith(
      "https://analytics.test/events",
      expect.objectContaining({ method: "POST" }),
    )
  })

  it("caps the body in bytes, not UTF-16 units, so a multi-byte payload cannot slip past", async () => {
    stubUpstream()
    // 8193 x "é": 8193 units, under the cap — but 16386 bytes, over the limit express applies.
    const body = "é".repeat(8193)
    const req = post(`${ANALYTICS_PREFIX}/events`, { body })
    expect((await proxyAnalytics(req, ENV))?.status).toBe(413)
  })

  it("swallows a body the client drops mid-flight, rather than 500ing out of the middleware", async () => {
    const req = post(`${ANALYTICS_PREFIX}/events`)
    vi.spyOn(req, "arrayBuffer").mockRejectedValue(new Error("aborted"))
    expect((await proxyAnalytics(req, ENV))?.status).toBe(204)
  })
})
