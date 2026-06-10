/**
 * Unit tests for the registry helper (resolution + extractors).
 */

import { describe, it, expect, vi } from "vitest"
import { fetchRegistry, relayerSetFor, l1AddressesFor } from "../../src/sweeper/registry.js"

const A = "0x" + "aa".repeat(20)
const B = "0x" + "bb".repeat(20)
const TOKEN = "0x" + "11".repeat(20)
const PORTAL = "0x" + "22".repeat(20)
const FACTORY = "0x" + "33".repeat(20)

function jsonRes(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) } as Response
}

const PAYLOAD = {
  l1Addresses: { testnet: { token: TOKEN, portal: PORTAL, factory: FACTORY } },
  relayers: { testnet: [A, B] },
}

describe("fetchRegistry", () => {
  it("fetches a direct registry URL", async () => {
    const doFetch = vi.fn(async () => jsonRes(PAYLOAD))
    const reg = await fetchRegistry("https://reg/addresses", doFetch as never)
    expect(reg).toEqual(PAYLOAD)
    expect(doFetch).toHaveBeenCalledTimes(1)
  })

  it("follows a /latest.json pointer to <base>/<version>.json", async () => {
    const doFetch = vi
      .fn()
      .mockResolvedValueOnce(jsonRes({ version: "0.0.1" }))
      .mockResolvedValueOnce(jsonRes(PAYLOAD))
    const reg = await fetchRegistry("https://reg/addresses/latest.json", doFetch as never)
    expect(reg).toEqual(PAYLOAD)
    expect(doFetch).toHaveBeenNthCalledWith(2, "https://reg/addresses/0.0.1.json")
  })

  it("throws on a non-ok response", async () => {
    const doFetch = vi.fn(async () => jsonRes({}, false, 503))
    await expect(fetchRegistry("https://reg", doFetch as never)).rejects.toThrow(/503/)
  })

  it("throws on a malformed pointer", async () => {
    const doFetch = vi.fn(async () => jsonRes({ notVersion: true }))
    await expect(
      fetchRegistry("https://reg/addresses/latest.json", doFetch as never),
    ).rejects.toThrow(/malformed registry pointer/)
  })
})

describe("relayerSetFor", () => {
  it("reads relayers[network]", () => {
    expect(relayerSetFor(PAYLOAD, "testnet")).toEqual([A, B])
  })
  it("returns [] when relayers or the network key is absent", () => {
    expect(relayerSetFor({ l1Addresses: {} }, "testnet")).toEqual([])
    expect(relayerSetFor(PAYLOAD, "mainnet")).toEqual([])
  })
})

describe("l1AddressesFor", () => {
  it("reads l1Addresses[network]", () => {
    expect(l1AddressesFor(PAYLOAD, "testnet")).toEqual({
      token: TOKEN,
      portal: PORTAL,
      factory: FACTORY,
    })
  })
  it("returns undefined fields when absent", () => {
    expect(l1AddressesFor({}, "testnet")).toEqual({
      token: undefined,
      portal: undefined,
      factory: undefined,
    })
  })
})
