import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { resolveProfileConfig, selectAccountFactory } from "../src/profileBoot.js"
import { configProfile, PROFILE_ACCOUNT_FACTORY, routedFetch } from "./fixtures/configProfile.js"
import { MANIFEST_SHARED, oxideManifest } from "./fixtures/oxideManifest.js"

const PROFILE_URL = "https://config.example/profiles/staging-v5.json"

const env = (overrides: Record<string, string | undefined> = {}) => ({
  CONFIG_PROFILE_URL: PROFILE_URL,
  CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
  NETWORK: "testnet",
  ...overrides,
})

const bothDocuments = (profile = configProfile(), manifest = oxideManifest()) =>
  routedFetch({ "config.example": profile, "manifest.example": manifest })

describe("resolveProfileConfig", () => {
  it("takes registry from the manifest, the FACTORY from the profile, chain id from the profile", async () => {
    const config = await resolveProfileConfig(env(), { fetchImpl: bothDocuments() })

    expect(config.registry).toBe(MANIFEST_SHARED.accountRegistry)
    // We deploy the factory ourselves on every network, so the profile is its source — oxide's
    // manifest still supplies the rest of the a1 stack.
    expect(config.factory).toBe(PROFILE_ACCOUNT_FACTORY)
    expect(config.ensDomain).toBe(MANIFEST_SHARED.ensDomain)
    expect(config.chainId).toBe(11155111n)
    expect(config.l1RpcUrl).toBe("https://sepolia.staging.example/rpc")
  })

  it("carries provenance, including a manifest gitSha nothing else could recover", async () => {
    const config = await resolveProfileConfig(env(), { fetchImpl: bothDocuments() })

    expect(config.provenance).toEqual({
      profileId: "staging-v5",
      versionId: "0.0.2",
      network: "testnet",
      profileUrl: PROFILE_URL,
      manifestUrl: "https://manifest.example/staging.json",
      manifestGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
    })
  })

  it("pins a version through CONFIG_VERSION while current points elsewhere", async () => {
    const profile = configProfile()
    profile.versions["0.0.1"] = {
      ...profile.versions["0.0.2"],
      l1RpcUrl: "https://pinned.staging.example/rpc",
    } as (typeof profile.versions)["0.0.2"]

    const config = await resolveProfileConfig(env({ CONFIG_VERSION: "0.0.1" }), {
      fetchImpl: bothDocuments(profile),
    })

    expect(config.provenance.versionId).toBe("0.0.1")
    expect(config.l1RpcUrl).toBe("https://pinned.staging.example/rpc")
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

  it("resolves mainnet like any tier — the factory from the profile's L1 entry", async () => {
    const profile = configProfile({ top: { network: "mainnet" }, shared: { l1ChainId: 1 } })
    const manifest = oxideManifest({ shared: { chainId: "1" } })

    const config = await resolveProfileConfig(env({ NETWORK: "mainnet" }), {
      fetchImpl: bothDocuments(profile, manifest),
    })

    expect(config.chainId).toBe(1n)
    expect(config.factory).toBe(PROFILE_ACCOUNT_FACTORY)
    // prod.json leaves ensDomain zero by design; the constant overlay supplies it.
    expect(config.ensDomain).toBe("zk.money")
  })

  it("refuses a mainnet manifest off the profile's pinned sha", async () => {
    const profile = configProfile({ top: { network: "mainnet" }, shared: { l1ChainId: 1 } })
    const manifest = oxideManifest({
      shared: { chainId: "1" },
      current: { gitSha: "f".repeat(40) },
    })

    await expect(
      resolveProfileConfig(env({ NETWORK: "mainnet" }), {
        fetchImpl: bothDocuments(profile, manifest),
      }),
    ).rejects.toThrow(/same-sha/)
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
    ).rejects.toThrow(/identifies as "staging-v5"/)
  })

  // accountFactory is deliberately absent here: it comes from the profile now, so the manifest
  // carrying none is no longer a refusal. The profile-side refusal is covered by
  // selectAccountFactory's own "fails closed on every network" case.
  it.each([
    ["registry", { accountRegistry: undefined }, /registry/],
    ["a zero registry", { accountRegistry: `0x${"0".repeat(40)}` }, /registry/],
    ["ensDomain", { ensDomain: undefined }, /ensDomain/],
  ])("refuses a manifest missing %s, naming the field", async (_label, shared, pattern) => {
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

  it("reports VERSION_NOT_FOUND only for an explicit override", async () => {
    await expect(
      resolveProfileConfig(env({ CONFIG_VERSION: "0.0.9" }), { fetchImpl: bothDocuments() }),
    ).rejects.toThrow(/version "0.0.9" is not in profile/)
  })
})

describe("selectAccountFactory", () => {
  const version = configProfile().versions["0.0.2"]
  const tuple = { accountFactory: MANIFEST_SHARED.accountFactory } as never

  it("takes the profile's factory on EVERY network, not the manifest tuple's", () => {
    // The two fixtures differ on purpose: this assertion can only pass for one rule. The deploy,
    // this service and the wallet must agree, or the op allowlist rejects every signup.
    expect(MANIFEST_SHARED.accountFactory).not.toBe(PROFILE_ACCOUNT_FACTORY)
    for (const network of [Network.SANDBOX, Network.TESTNET, Network.MAINNET]) {
      expect(selectAccountFactory({ network, tuple, version })).toBe(PROFILE_ACCOUNT_FACTORY)
    }
  })

  it("fails closed on every network when the profile carries no L1 entry", () => {
    const bare = { ...version, contracts: {} } as never
    for (const network of [Network.SANDBOX, Network.TESTNET, Network.MAINNET]) {
      expect(() => selectAccountFactory({ network, tuple, version: bare })).toThrow(
        /no L1 accountFactory entry/,
      )
    }
  })
})
