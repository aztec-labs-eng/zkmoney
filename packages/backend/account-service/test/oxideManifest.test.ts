import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { OxideManifestValidationError } from "@obsidion/core/oxide"
import { loadOxideManifest } from "../src/oxideManifest.js"
import { jsonFetch, MANIFEST_ENTRY, oxideManifest } from "./fixtures/oxideManifest.js"

const base = {
  manifestUrl: "https://manifest.example/staging.v4.json",
  portal: MANIFEST_ENTRY.portal,
  network: Network.TESTNET,
}

describe("loadOxideManifest", () => {
  it("resolves the pinned portal's tuple, with nameRegistry surfacing as registry", async () => {
    const { tuple } = await loadOxideManifest({ ...base, fetchImpl: jsonFetch(oxideManifest()) })

    expect(tuple.portal).toBe(MANIFEST_ENTRY.portal)
    expect(tuple.version).toBe(MANIFEST_ENTRY.label)
    expect(tuple.registry).toBe(MANIFEST_ENTRY.nameRegistry)
    expect(tuple.accountMetadataRegistry).toBe(MANIFEST_ENTRY.accountMetadataRegistry)
    expect(tuple.accountFactory).toBe(MANIFEST_ENTRY.accountFactory)
    expect(tuple.ensDomain).toBe(MANIFEST_ENTRY.ensDomain)
  })

  it("selects the entry by portal, compared case-insensitively", async () => {
    const { tuple } = await loadOxideManifest({
      ...base,
      portal: MANIFEST_ENTRY.portal.toLowerCase(),
      fetchImpl: jsonFetch(oxideManifest()),
    })

    expect(tuple.portal).toBe(MANIFEST_ENTRY.portal)
  })

  it("overlays entryPoint and ensDomain on mainnet even when the manifest zeroes them", async () => {
    const prod = oxideManifest({ entry: { entryPoint: undefined, ensDomain: undefined } })
    const { tuple } = await loadOxideManifest({
      ...base,
      network: Network.MAINNET,
      expectedGitSha: MANIFEST_ENTRY.gitSha,
      fetchImpl: jsonFetch(prod),
    })

    expect(tuple.entryPoint).toBe("0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108")
    expect(tuple.ensDomain).toBe("zk.money")
  })

  it("enforces expectedGitSha on mainnet and ignores it elsewhere", async () => {
    const opts = { ...base, expectedGitSha: "0".repeat(40), fetchImpl: jsonFetch(oxideManifest()) }

    await expect(loadOxideManifest({ ...opts, network: Network.MAINNET })).rejects.toThrow(
      OxideManifestValidationError,
    )
    await expect(loadOxideManifest(opts)).resolves.toBeDefined()
  })

  it("names the pinned portal and the available ones when the manifest lacks it", async () => {
    await expect(
      loadOxideManifest({
        ...base,
        portal: "0x" + "1".repeat(40),
        fetchImpl: jsonFetch(oxideManifest()),
      }),
    ).rejects.toThrow(/0x1111111111111111111111111111111111111111.*available/)
  })

  it("surfaces the URL on a non-ok response", async () => {
    await expect(loadOxideManifest({ ...base, fetchImpl: jsonFetch({}, 500) })).rejects.toThrow(
      /manifest.example/,
    )
  })
})

describe("loadOxideManifest — chainId", () => {
  it("normalizes the entry's decimal string into a bigint", async () => {
    const { chainId } = await loadOxideManifest({ ...base, fetchImpl: jsonFetch(oxideManifest()) })

    // Oxide publishes a string; the profile carries a number. Only bigint compares correctly.
    expect(chainId).toBe(11155111n)
  })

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

describe("loadOxideManifest — parity with front-core's loader", () => {
  // Both implementations must produce the same tuple from the same document. They are duplicated
  // deliberately (this service cannot take front-core's @aztec weight); this is the fence.
  it.each([
    ["testnet", Network.TESTNET, undefined],
    ["mainnet", Network.MAINNET, MANIFEST_ENTRY.gitSha],
  ])("agrees on %s", async (_label, network, expectedGitSha) => {
    const { loadOxideManifestTuple } = await import(
      "../../../front-core/src/oxide/loadOxideManifestTuple.js"
    )
    const opts = { ...base, network, expectedGitSha }

    const mine = await loadOxideManifest({ ...opts, fetchImpl: jsonFetch(oxideManifest()) })
    const theirs = await loadOxideManifestTuple({ ...opts, fetchImpl: jsonFetch(oxideManifest()) })

    expect(mine.tuple).toEqual(theirs)
  })
})
