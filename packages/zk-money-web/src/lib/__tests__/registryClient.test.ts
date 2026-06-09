import { describe, it, expect, vi, afterEach } from "vitest"
import { resolveTokenAddress, VERSION_PATTERN } from "../registryClient"

const BASE = "https://addresses.dev.zk.money"
const TOKEN = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"

function mockFetch(map: Record<string, unknown>) {
  globalThis.fetch = vi.fn(async (url: unknown) => {
    const entry = map[String(url)]
    if (entry === undefined) return { ok: false, status: 404, json: async () => ({}) } as unknown as Response
    return { ok: true, status: 200, json: async () => entry } as unknown as Response
  }) as unknown as typeof fetch
}

afterEach(() => vi.restoreAllMocks())

describe("resolveTokenAddress", () => {
  it("resolves latest -> version -> token for the network", async () => {
    mockFetch({
      [`${BASE}/addresses/latest.json`]: { version: "0.0.1" },
      [`${BASE}/addresses/0.0.1.json`]: { l1Addresses: { testnet: { token: TOKEN } } },
    })
    expect(await resolveTokenAddress(BASE, "testnet")).toBe(TOKEN.toLowerCase())
  })

  it("throws on a malformed version (path-traversal guard)", async () => {
    mockFetch({ [`${BASE}/addresses/latest.json`]: { version: "../etc" } })
    await expect(resolveTokenAddress(BASE, "testnet")).rejects.toThrow()
  })

  it("throws when the network entry is missing", async () => {
    mockFetch({
      [`${BASE}/addresses/latest.json`]: { version: "0.0.1" },
      [`${BASE}/addresses/0.0.1.json`]: { l1Addresses: { mainnet: { token: TOKEN } } },
    })
    await expect(resolveTokenAddress(BASE, "testnet")).rejects.toThrow(/testnet\.token/)
  })
})

describe("VERSION_PATTERN pin", () => {
  it("matches web-faucet/api/registry.ts byte-for-byte", () => {
    expect(VERSION_PATTERN.source).toBe("^\\d+\\.\\d+\\.\\d+$")
  })
})
