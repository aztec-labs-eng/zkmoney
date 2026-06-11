import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const SEED_TOKEN = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
const VALID_PK = `0x${"1".repeat(64)}`

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as unknown as Response
}

function malformedResponse(status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => {
      throw new Error("invalid json")
    },
  } as unknown as Response
}

// Single-GET oxide manifest fetch: dev.json → versions.v4.current.token.
function mockManifest(token: unknown, stream = "v4") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("dev.json")) {
        return jsonResponse({
          schemaVersion: "2",
          versions: { [stream]: { current: { token } } },
        })
      }
      throw new Error(`unexpected url ${url}`)
    }),
  )
}

describe("resolveTokenAddress", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("returns the lowercased address from the manifest's pinned stream", async () => {
    mockManifest(SEED_TOKEN)
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(SEED_TOKEN)
  })

  it("returns whatever address the manifest publishes (no pinned allowlist)", async () => {
    const rotated = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"
    mockManifest(rotated)
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(rotated)
  })

  it("accepts a mixed-case manifest address and normalizes it", async () => {
    mockManifest(SEED_TOKEN.toUpperCase().replace("0X", "0x"))
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(SEED_TOKEN)
  })

  it("throws when the pinned stream is absent from the manifest", async () => {
    mockManifest(SEED_TOKEN, "vtest")
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow(
      "oxide manifest missing versions.v4.current.token",
    )
  })

  it("throws when the manifest GET returns 5xx", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({}, false, 503)))
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow("oxide manifest fetch failed: HTTP 503")
  })

  it("throws when the manifest returns malformed JSON", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => malformedResponse()))
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow("oxide manifest returned malformed JSON")
  })

  it("throws when the token field is missing or not a 20-byte hex address", async () => {
    mockManifest("0x1234")
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow(
      "oxide manifest missing versions.v4.current.token",
    )
  })
})

// Build minimal Vercel req/res doubles.
function mockReq(overrides: Partial<{ method: string; headers: Record<string, string>; body: unknown }>) {
  return {
    method: overrides.method ?? "POST",
    headers: overrides.headers ?? { "content-type": "application/json" },
    body: overrides.body,
  } as never
}

function mockRes() {
  const captured: { status?: number; body?: unknown } = {}
  const res = {
    status(code: number) {
      captured.status = code
      return res
    },
    json(payload: unknown) {
      captured.body = payload
      return res
    },
  }
  return { res: res as never, captured }
}

describe("mint handler guards", () => {
  beforeEach(() => {
    vi.resetModules()
    delete process.env.MINTER_PRIVATE_KEY
  })
  afterEach(() => vi.unstubAllGlobals())

  it("rejects non-POST methods with 405", async () => {
    const { default: handler } = await import("./mint")
    const { res, captured } = mockRes()
    await handler(mockReq({ method: "GET" }), res)
    expect(captured.status).toBe(405)
  })

  it("rejects non-JSON Content-Type with 415", async () => {
    const { default: handler } = await import("./mint")
    const { res, captured } = mockRes()
    await handler(mockReq({ headers: { "content-type": "text/plain" } }), res)
    expect(captured.status).toBe(415)
  })

  it("rejects a missing/invalid address with 400", async () => {
    const { default: handler } = await import("./mint")
    const { res, captured } = mockRes()
    await handler(mockReq({ body: { address: "0xnope" } }), res)
    expect(captured.status).toBe(400)
  })

  it("returns 500 when MINTER_PRIVATE_KEY is unset", async () => {
    const { default: handler } = await import("./mint")
    const { res, captured } = mockRes()
    await handler(mockReq({ body: { address: SEED_TOKEN } }), res)
    expect(captured.status).toBe(500)
    expect(captured.body).toEqual({ error: "MINTER_PRIVATE_KEY is not configured" })
  })

  it("returns 500 when MINTER_PRIVATE_KEY is malformed", async () => {
    process.env.MINTER_PRIVATE_KEY = "0xtooshort"
    const { default: handler } = await import("./mint")
    const { res, captured } = mockRes()
    await handler(mockReq({ body: { address: SEED_TOKEN } }), res)
    expect(captured.status).toBe(500)
    expect(captured.body).toEqual({
      error: "MINTER_PRIVATE_KEY is not a 0x-prefixed 32-byte hex string",
    })
  })

  it("returns 502 when the registry fetch throws", async () => {
    process.env.MINTER_PRIVATE_KEY = VALID_PK
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("network down")
    }))
    const { default: handler } = await import("./mint")
    const { res, captured } = mockRes()
    await handler(mockReq({ body: { address: SEED_TOKEN } }), res)
    expect(captured.status).toBe(502)
    expect(captured.body).toEqual({ error: "network down" })
  })
})
