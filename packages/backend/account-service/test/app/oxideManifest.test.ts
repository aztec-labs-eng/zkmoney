import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { loadOxideManifest } from "../../src/oxideManifest.js"
import { jsonFetch, MANIFEST_ENTRY, oxideManifest } from "../fixtures/oxideManifest.js"

const base = {
  manifestUrl: "https://manifest.example/staging.v4.json",
  portal: MANIFEST_ENTRY.portal,
  network: Network.TESTNET,
}

describe("loadOxideManifest", () => {
  it("selects the entry by portal, compared case-insensitively", async () => {
    const { tuple } = await loadOxideManifest({
      ...base,
      portal: MANIFEST_ENTRY.portal.toLowerCase(),
      fetchImpl: jsonFetch(oxideManifest()),
    })

    expect(tuple.portal).toBe(MANIFEST_ENTRY.portal)
  })
})

describe("loadOxideManifest — chainId", () => {
  it.each([
    ["absent", undefined],
    ["empty", ""],
    ["zero", "0"],
    ["non-numeric", "mainnet"],
    ["padded", " 11155111 "],
    ["hex", "0xaa36a7"],
    ["a number rather than a string", 11155111],
  ])("rejects %s", async (_label, chainId) => {
    await expect(
      loadOxideManifest({ ...base, fetchImpl: jsonFetch(oxideManifest({ entry: { chainId } })) }),
    ).rejects.toThrow(/chainId/)
  })
})
