import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { OxideManifestValidationError } from "@obsidion/core/oxide"
import { loadOxideManifest } from "../src/oxideManifest.js"
import { jsonFetch, MANIFEST_SHARED, oxideManifest } from "./fixtures/oxideManifest.js"

const base = {
  manifestUrl: "https://manifest.example/staging.json",
  version: "v5",
  network: Network.TESTNET,
}

describe("loadOxideManifest", () => {
  it("resolves the pinned version's tuple, with nameRegistry surfacing as registry", async () => {
    const { tuple } = await loadOxideManifest({ ...base, fetchImpl: jsonFetch(oxideManifest()) })

    expect(tuple.registry).toBe(MANIFEST_SHARED.nameRegistry)
    expect(tuple.accountMetadataRegistry).toBe(MANIFEST_SHARED.accountMetadataRegistry)
    expect(tuple.accountFactory).toBe(MANIFEST_SHARED.accountFactory)
    expect(tuple.ensDomain).toBe(MANIFEST_SHARED.ensDomain)
  })

  it("reads a schema-v2 manifest carrying the fields flat in current", async () => {
    const v2 = {
      schemaVersion: "2",
      shared: { chainId: "11155111", token: MANIFEST_SHARED.token },
      versions: {
        v5: {
          current: {
            ...oxideManifest().versions.v5.current,
            nameRegistry: MANIFEST_SHARED.nameRegistry,
            ensDomain: MANIFEST_SHARED.ensDomain,
          },
        },
      },
    }
    const { tuple } = await loadOxideManifest({ ...base, fetchImpl: jsonFetch(v2) })

    expect(tuple.registry).toBe(MANIFEST_SHARED.nameRegistry)
    expect(tuple.ensDomain).toBe(MANIFEST_SHARED.ensDomain)
  })

  it("overlays entryPoint and ensDomain on mainnet even when the manifest zeroes them", async () => {
    const prod = oxideManifest({ shared: { entryPoint: undefined, ensDomain: undefined } })
    const { tuple } = await loadOxideManifest({
      ...base,
      network: Network.MAINNET,
      expectedGitSha: oxideManifest().versions.v5.current.gitSha,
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

  it("names the version when the manifest has no entry for it", async () => {
    await expect(
      loadOxideManifest({ ...base, version: "v9", fetchImpl: jsonFetch(oxideManifest()) }),
    ).rejects.toThrow(/v9/)
  })

  it("surfaces the URL on a non-ok response", async () => {
    await expect(loadOxideManifest({ ...base, fetchImpl: jsonFetch({}, 500) })).rejects.toThrow(
      /manifest.example/,
    )
  })
})

describe("loadOxideManifest — shared.chainId", () => {
  it("normalizes the decimal string into a bigint", async () => {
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
      loadOxideManifest({ ...base, fetchImpl: jsonFetch(oxideManifest({ shared: { chainId } })) }),
    ).rejects.toThrow(/chainId/)
  })
})

describe("loadOxideManifest — parity with front-core's loader", () => {
  // Both implementations must produce the same tuple from the same document. They are duplicated
  // deliberately (this service cannot take front-core's @aztec weight); this is the fence.
  it.each([
    ["testnet", Network.TESTNET, undefined],
    ["mainnet", Network.MAINNET, oxideManifest().versions.v5.current.gitSha],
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

describe("loadOxideManifest — v4 portal pin", () => {
  const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"
  const v4 = {
    schemaVersion: "4",
    deployments: [
      {
        schemaVersion: "1",
        label: "v1",
        portal: PORTAL,
        deployedAt: "2026-09-01T20:52:40.152Z",
        updatedAt: "2026-09-01T20:52:40.152Z",
        gitSha: "3ff4479405521b6f96369910fa3f3c526eddca96",
        rollupVersion: "1821665230",
        chainId: "11155111",
        token: MANIFEST_SHARED.token,
        l2Token: "0x0b7aaacded16373356f9b8dbcc95d6b002463b050af1d8f18aa3c80a6c820d95",
        enclaveUrl: "https://v1.staging.oxide.zk.money/rpc",
        nameRegistry: MANIFEST_SHARED.accountRegistry,
        ensDomain: MANIFEST_SHARED.ensDomain,
        entryPoint: MANIFEST_SHARED.entryPoint,
      },
    ],
  }

  it("selects the entry by portal and reads chainId from it", async () => {
    const { tuple, chainId } = await loadOxideManifest({
      ...base,
      manifestUrl: "https://manifest.example/staging.v4.json",
      version: "v1",
      portal: PORTAL.toLowerCase(),
      fetchImpl: jsonFetch(v4),
    })
    expect(tuple.portal).toBe(PORTAL)
    expect(tuple.version).toBe("v1")
    expect(tuple.registry).toBe(MANIFEST_SHARED.accountRegistry)
    expect(chainId).toBe(11155111n)
  })

  it("names the pinned portal when the manifest lacks it", async () => {
    await expect(
      loadOxideManifest({
        ...base,
        version: "v1",
        portal: "0x" + "1".repeat(40),
        fetchImpl: jsonFetch(v4),
      }),
    ).rejects.toThrow(/0x1111111111111111111111111111111111111111.*available/)
  })
})
