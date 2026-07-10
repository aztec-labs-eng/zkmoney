import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Stub only the wallet client so the mint handler's decimals()/mint calls are
// controllable; everything else in viem (isAddress, http, publicActions) is real.
const viemMocks = vi.hoisted(() => ({ readContract: vi.fn(), writeContract: vi.fn() }))
vi.mock("viem", async () => {
  const actual = await vi.importActual<typeof import("viem")>("viem")
  const client = {
    account: { address: "0x0000000000000000000000000000000000000001" },
    readContract: viemMocks.readContract,
    writeContract: viemMocks.writeContract,
  }
  return { ...actual, createWalletClient: () => ({ ...client, extend: () => client }) }
})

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

const L2_TOKEN = "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517"
const PORTAL = "0xd0f9d0c24acd6374a654c61cb2662e6250cdb4f1"

// A full, valid `current` tuple — the faucet now shares the runtime's strict
// `extractOxideEnvTuple`, which validates every load-bearing field (timestamp,
// portal, token, l2Token, enclaveUrl), not just `token`.
function currentTuple(overrides: Record<string, unknown> = {}) {
  return {
    version: "v4",
    timestamp: "2026-06-12T19:38:53.989Z",
    portal: PORTAL,
    token: SEED_TOKEN,
    l2Token: L2_TOKEN,
    enclaveUrl: "http://3.80.68.113:8080/rpc",
    ...overrides,
  }
}

// Single-GET oxide manifest fetch: staging.json → versions.v4.current tuple.
function mockManifest(overrides: Record<string, unknown> = {}, stream = "v4") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("staging.json")) {
        return jsonResponse({
          schemaVersion: "2",
          versions: { [stream]: { current: currentTuple(overrides) } },
        })
      }
      throw new Error(`unexpected url ${url}`)
    }),
  )
}

describe("resolveTokenAddress", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("returns the lowercased address from the manifest's pinned stream", async () => {
    mockManifest()
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(SEED_TOKEN)
  })

  it("returns whatever address the manifest publishes (no pinned allowlist)", async () => {
    const rotated = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"
    mockManifest({ token: rotated })
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(rotated)
  })

  it("accepts a mixed-case manifest address and normalizes it", async () => {
    mockManifest({ token: SEED_TOKEN.toUpperCase().replace("0X", "0x") })
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(SEED_TOKEN)
  })

  it("throws when the pinned stream is absent from the manifest", async () => {
    mockManifest({}, "vtest")
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow(/no entry for pinned version/)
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
    mockManifest({ token: "0x1234" })
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow(/token is missing or malformed/)
  })
})

// dev.json relocated the deployment-wide `token` into a top-level `shared` block;
// `current` no longer carries it. The faucet shares the runtime parser, so it must
// source the token `shared ?? current` to track the live v4 layout.
function mockDevManifest(
  sharedToken: unknown,
  currentOverrides: Record<string, unknown> = {},
  stream = "v4",
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("staging.json")) {
        return jsonResponse({
          schemaVersion: "2",
          shared: { token: sharedToken },
          versions: { [stream]: { current: currentTuple({ token: undefined, ...currentOverrides }) } },
        })
      }
      throw new Error(`unexpected url ${url}`)
    }),
  )
}

describe("resolveTokenAddress — dev.json shared-block shape", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("sources the token from the top-level shared block when current omits it", async () => {
    mockDevManifest(SEED_TOKEN)
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(SEED_TOKEN)
  })

  it("prefers shared.token over a stale token left in current", async () => {
    const stale = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"
    mockDevManifest(SEED_TOKEN, { token: stale })
    const { resolveTokenAddress } = await import("./registry")
    expect(await resolveTokenAddress()).toBe(SEED_TOKEN)
  })

  it("throws when neither shared nor current carries a valid token", async () => {
    mockDevManifest("0x1234")
    const { resolveTokenAddress } = await import("./registry")
    await expect(resolveTokenAddress()).rejects.toThrow(/token is missing or malformed/)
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

describe("mint handler amount scaling", () => {
  beforeEach(() => {
    vi.resetModules()
    process.env.MINTER_PRIVATE_KEY = VALID_PK
    mockManifest() // resolveTokenAddress → SEED_TOKEN
    viemMocks.readContract.mockReset()
    viemMocks.writeContract.mockReset().mockResolvedValue("0xdeadbeef")
  })
  afterEach(() => vi.unstubAllGlobals())

  it("mints 1000×10^6 when the token reports 6 decimals", async () => {
    viemMocks.readContract.mockResolvedValue(6)
    const { default: handler } = await import("./mint")
    const { res, captured } = mockRes()
    await handler(mockReq({ body: { address: SEED_TOKEN } }), res)
    expect(captured.status).toBe(200)
    expect(viemMocks.writeContract).toHaveBeenCalledWith(
      expect.objectContaining({ args: [SEED_TOKEN, 1_000_000_000n] }),
    )
  })

  it("mints 1000×10^18 when the token reports 18 decimals", async () => {
    viemMocks.readContract.mockResolvedValue(18)
    const { default: handler } = await import("./mint")
    const { res, captured } = mockRes()
    await handler(mockReq({ body: { address: SEED_TOKEN } }), res)
    expect(captured.status).toBe(200)
    expect(viemMocks.writeContract).toHaveBeenCalledWith(
      expect.objectContaining({ args: [SEED_TOKEN, 1_000_000_000_000_000_000_000n] }),
    )
  })

  it("aborts with 502 and never mints when decimals() is unreadable", async () => {
    viemMocks.readContract.mockRejectedValue(new Error("decimals revert"))
    const { default: handler } = await import("./mint")
    const { res, captured } = mockRes()
    await handler(mockReq({ body: { address: SEED_TOKEN } }), res)
    expect(captured.status).toBe(502)
    expect(viemMocks.writeContract).not.toHaveBeenCalled()
  })
})
