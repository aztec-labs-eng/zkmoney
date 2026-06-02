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

// Two-step registry fetch: latest.json → <version>.json.
function mockRegistry(version: string, token: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("latest.json")) return jsonResponse({ version })
      if (url.endsWith(`${version}.json`)) {
        return jsonResponse({ l1Addresses: { testnet: { token } } })
      }
      throw new Error(`unexpected url ${url}`)
    }),
  )
}

describe("resolveTokenAddress", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("returns the lowercased allowlisted address from the registry pair", async () => {
    mockRegistry("0.0.1", SEED_TOKEN)
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(SEED_TOKEN)
  })

  it("accepts a mixed-case registry address and normalizes it", async () => {
    mockRegistry("0.0.1", SEED_TOKEN.toUpperCase().replace("0X", "0x"))
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(SEED_TOKEN)
  })

  it("throws when latest.json is missing .version", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({})))
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow(
      "registry latest.json version is missing or malformed",
    )
  })

  it.each(["../x", "0.0.1-rc.1", "0.0", ".."])(
    "throws when .version is malformed: %s",
    async (version) => {
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ version })))
      const { resolveTokenAddress } = await import("./registry")
      await expect(resolveTokenAddress()).rejects.toThrow(
        "registry latest.json version is missing or malformed",
      )
    },
  )

  it("throws when latest.json GET returns 5xx", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({}, false, 503)))
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow("latest.json fetch failed: HTTP 503")
  })

  it("throws when latest.json returns malformed JSON", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => malformedResponse()))
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow("latest.json returned malformed JSON")
  })

  it("throws when <version>.json GET returns 4xx/5xx", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("latest.json") ? jsonResponse({ version: "0.0.1" }) : jsonResponse({}, false, 500),
      ),
    )
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow("registry 0.0.1.json fetch failed: HTTP 500")
  })

  it("throws when <version>.json returns malformed JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("latest.json") ? jsonResponse({ version: "0.0.1" }) : malformedResponse(),
      ),
    )
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow("registry 0.0.1.json returned malformed JSON")
  })

  it("throws when the token field is missing or not a 20-byte hex address", async () => {
    mockRegistry("0.0.1", "0x1234")
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow(
      "registry 0.0.1.json missing l1Addresses.testnet.token",
    )
  })

  it("throws when the registry address is not in the allowlist", async () => {
    const other = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"
    mockRegistry("0.0.1", other)
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow(
      `unrecognised L1 token from registry: ${other}`,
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
