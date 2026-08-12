import { describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { resolveProfileConfig, selectAccountFactory } from "../src/profileBoot.js"
import { configProfile, PROFILE_ACCOUNT_FACTORY, routedFetch } from "./fixtures/configProfile.js"
import { MANIFEST_SHARED, oxideManifest } from "./fixtures/oxideManifest.js"

const PROFILE_URL = "https://config.example/profiles/staging.json"

const env = (overrides: Record<string, string | undefined> = {}) => ({
  CONFIG_PROFILE_URL: PROFILE_URL,
  CONFIG_EXPECTED_PROFILE_ID: "staging",
  NETWORK: "testnet",
  ...overrides,
})

const bothDocuments = (profile = configProfile(), manifest = oxideManifest()) =>
  routedFetch({ "config.example": profile, "manifest.example": manifest })

describe("resolveProfileConfig", () => {
  it("takes registry and factory from the manifest and chain id from the profile", async () => {
    const config = await resolveProfileConfig(env(), { fetchImpl: bothDocuments() })

    expect(config.registry).toBe(MANIFEST_SHARED.accountRegistry)
    expect(config.factory).toBe(MANIFEST_SHARED.accountFactory)
    expect(config.ensDomain).toBe(MANIFEST_SHARED.ensDomain)
    expect(config.chainId).toBe(11155111n)
    expect(config.l1RpcUrl).toBe("https://sepolia.staging.example/rpc")
  })

  it("carries provenance, including a manifest gitSha nothing else could recover", async () => {
    const config = await resolveProfileConfig(env(), { fetchImpl: bothDocuments() })

    expect(config.provenance).toEqual({
      profileId: "staging",
      versionId: "v5",
      network: "testnet",
      profileUrl: PROFILE_URL,
      manifestUrl: "https://manifest.example/staging.json",
      manifestGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
    })
  })

  it("resolves a non-canonical version through CONFIG_VERSION", async () => {
    const profile = configProfile()
    profile.versions.v4 = {
      ...profile.versions.v5,
      l1RpcUrl: "https://v4.staging.example/rpc",
    } as (typeof profile.versions)["v5"]

    const config = await resolveProfileConfig(env({ CONFIG_VERSION: "v4" }), {
      fetchImpl: bothDocuments(profile),
    })

    expect(config.provenance.versionId).toBe("v4")
    expect(config.l1RpcUrl).toBe("https://v4.staging.example/rpc")
  })
})

describe("resolveProfileConfig — refusals", () => {
  it.each(["CONFIG_PROFILE_URL", "CONFIG_EXPECTED_PROFILE_ID", "NETWORK"])(
    "refuses to start without %s",
    async (key) => {
      await expect(
        resolveProfileConfig(env({ [key]: undefined }), { fetchImpl: bothDocuments() }),
      ).rejects.toThrow(new RegExp(key))
    },
  )

  it("refuses mainnet before fetching anything", async () => {
    const fetchImpl = vi.fn(bothDocuments()) as unknown as typeof fetch

    await expect(resolveProfileConfig(env({ NETWORK: "mainnet" }), { fetchImpl })).rejects.toThrow(
      /not available on mainnet/,
    )
    // Gated on the trusted env value, so the untrusted document never gets a say in whether its own
    // gate applies — and is never even retrieved.
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("refuses a profile whose network disagrees with NETWORK", async () => {
    // Internally consistent — the schema pins l1ChainId to network, so a sandbox profile must carry
    // 31337 or it fails during parse and never reaches the check under test.
    const profile = configProfile({ top: { network: "sandbox" }, shared: { l1ChainId: 31337 } })

    await expect(
      resolveProfileConfig(env(), { fetchImpl: bothDocuments(profile) }),
    ).rejects.toThrow(/network "sandbox" but NETWORK is "testnet"/)
  })

  it("refuses a profile whose id is not the expected one", async () => {
    await expect(
      resolveProfileConfig(env({ CONFIG_EXPECTED_PROFILE_ID: "mainnet" }), {
        fetchImpl: bothDocuments(),
      }),
    ).rejects.toThrow(/identifies as "staging"/)
  })

  it.each([
    ["registry", { accountRegistry: undefined }, /registry/],
    ["a zero registry", { accountRegistry: `0x${"0".repeat(40)}` }, /registry/],
    ["accountFactory", { accountFactory: undefined }, /accountFactory/],
    ["a zero accountFactory", { accountFactory: `0x${"0".repeat(40)}` }, /accountFactory/],
    ["ensDomain", { ensDomain: undefined }, /ensDomain/],
  ])("refuses a manifest missing %s, naming the field", async (_label, shared, pattern) => {
    // Asserting the field name, not just that something threw — a bare rejection would also pass
    // for a schema failure or a mis-wired fixture, which is the failure mode these guard.
    await expect(
      resolveProfileConfig(env(), {
        fetchImpl: bothDocuments(configProfile(), oxideManifest({ shared })),
      }),
    ).rejects.toThrow(pattern)
  })

  it("refuses when the profile and manifest disagree about the chain", async () => {
    const manifest = oxideManifest({ shared: { chainId: "1" } })

    await expect(
      resolveProfileConfig(env(), { fetchImpl: bothDocuments(configProfile(), manifest) }),
    ).rejects.toThrow(/disagrees with oxide manifest chainId/)
  })

  it("accepts a numeric profile chain id against the manifest's string form", async () => {
    // The whole point of normalizing: `11155111 !== "11155111"` would reject every honest document.
    const config = await resolveProfileConfig(env(), { fetchImpl: bothDocuments() })

    expect(config.chainId).toBe(11155111n)
  })

  it("rejects a canonical naming a missing version during parse, not resolution", async () => {
    const profile = configProfile({ top: { canonical: "v9" } })

    // The schema catches this before any resolver runs, so the failure is INVALID_PROFILE.
    await expect(
      resolveProfileConfig(env(), { fetchImpl: bothDocuments(profile) }),
    ).rejects.toThrow(/schema violations|canonical/)
  })

  it("reports VERSION_NOT_FOUND only for an explicit override", async () => {
    await expect(
      resolveProfileConfig(env({ CONFIG_VERSION: "v9" }), { fetchImpl: bothDocuments() }),
    ).rejects.toThrow(/version "v9" is not in profile/)
  })
})

describe("selectAccountFactory", () => {
  const version = configProfile().versions.v5
  const tuple = { accountFactory: MANIFEST_SHARED.accountFactory } as never

  it("takes oxide's factory off mainnet", () => {
    // The two fixtures differ on purpose: this assertion can only pass for one rule.
    expect(MANIFEST_SHARED.accountFactory).not.toBe(PROFILE_ACCOUNT_FACTORY)
    expect(selectAccountFactory({ network: Network.TESTNET, tuple, version })).toBe(
      MANIFEST_SHARED.accountFactory,
    )
  })

  it("takes the profile's factory on mainnet", () => {
    expect(selectAccountFactory({ network: Network.MAINNET, tuple, version })).toBe(
      PROFILE_ACCOUNT_FACTORY,
    )
  })
})
