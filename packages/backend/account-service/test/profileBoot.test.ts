import { createHash } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { resolveProfileConfig } from "../src/profileBoot.js"
import { configProfile, routedFetch } from "./fixtures/configProfile.js"
import { MANIFEST_ENTRY, oxideManifest } from "./fixtures/oxideManifest.js"

const PROFILE_URL = "https://config.example/profiles/v5/current.json"

const env = (overrides: Record<string, string | undefined> = {}) => ({
  CONFIG_PROFILE_URL: PROFILE_URL,
  CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
  NETWORK: "testnet",
  ...overrides,
})

const bothDocuments = (profile = configProfile(), manifest = oxideManifest()) =>
  routedFetch({ "config.example": profile, "manifest.example": manifest })

// The registry fallback never dials in tests; each case says what the registry would answer.
const registryAnswers =
  (controller: `0x${string}` | undefined) => async (): Promise<`0x${string}` | undefined> =>
    controller
const noController = registryAnswers(undefined)
const ONCHAIN_CONTROLLER = "0x5E10F73e7a4E7c319C5916249Fa0dD3152EE508B" as const

describe("resolveProfileConfig", () => {
  it("takes registry and controller from the manifest and chain id from the profile", async () => {
    const readRegistrationController = vi.fn(registryAnswers(ONCHAIN_CONTROLLER))
    const config = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(),
      readRegistrationController,
    })

    expect(config.registry).toBe(MANIFEST_ENTRY.nameRegistry)
    expect(config.registrationController).toBe(MANIFEST_ENTRY.registrationController)
    expect(config.chainId).toBe(11155111n)
    expect(config.l1RpcUrl).toBe("https://sepolia.staging.example/rpc")
    expect(config.provenance.registrationControllerSource).toBe("manifest")
    expect(readRegistrationController).not.toHaveBeenCalled()
  })

  it.each([
    ["absent", undefined],
    ["oxide's zero placeholder", `0x${"0".repeat(40)}`],
  ])(
    "leaves the controller unset when the manifest's is %s and the registry has none",
    async (_label, value) => {
      const config = await resolveProfileConfig(env(), {
        fetchImpl: bothDocuments(
          configProfile(),
          oxideManifest({ entry: { registrationController: value } }),
        ),
        readRegistrationController: noController,
      })

      expect(config.registrationController).toBeUndefined()
      expect(config.provenance.registrationControllerSource).toBe("none")
    },
  )

  it("reads the controller from the registry when the manifest omits it", async () => {
    const readRegistrationController = vi.fn(registryAnswers(ONCHAIN_CONTROLLER))
    const config = await resolveProfileConfig(env({ OXIDE_ACCOUNT_L1_RPC_URL: " " }), {
      fetchImpl: bothDocuments(
        configProfile(),
        oxideManifest({ entry: { registrationController: undefined } }),
      ),
      readRegistrationController,
    })

    expect(config.registrationController).toBe(ONCHAIN_CONTROLLER)
    expect(config.provenance.registrationControllerSource).toBe("registry")
    // A blank env endpoint counts as unset: the profile's node is dialed.
    expect(readRegistrationController).toHaveBeenCalledWith(
      MANIFEST_ENTRY.nameRegistry,
      "https://sepolia.staging.example/rpc",
      11155111n,
    )
  })

  it("dials the env endpoint for the registry read when one is set", async () => {
    const readRegistrationController = vi.fn(registryAnswers(ONCHAIN_CONTROLLER))
    await resolveProfileConfig(env({ OXIDE_ACCOUNT_L1_RPC_URL: "https://keyed.example/rpc" }), {
      fetchImpl: bothDocuments(
        configProfile(),
        oxideManifest({ entry: { registrationController: undefined } }),
      ),
      readRegistrationController,
    })

    expect(readRegistrationController).toHaveBeenCalledWith(
      MANIFEST_ENTRY.nameRegistry,
      "https://keyed.example/rpc",
      11155111n,
    )
  })

  it("boots without terms when the registry read fails", async () => {
    const config = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(
        configProfile(),
        oxideManifest({ entry: { registrationController: undefined } }),
      ),
      readRegistrationController: async () => {
        throw new Error("rpc down")
      },
    })

    expect(config.registrationController).toBeUndefined()
    expect(config.provenance.registrationControllerSource).toBe("none")
  })

  it("carries provenance, including a manifest gitSha nothing else could recover", async () => {
    const config = await resolveProfileConfig(env(), { fetchImpl: bothDocuments() })

    expect(config.provenance).toEqual({
      profileId: "staging-v5",
      versionId: "0.0.2",
      network: "testnet",
      profileUrl: PROFILE_URL,
      manifestUrl: "https://manifest.example/staging.v4.json",
      manifestGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
      registrationControllerSource: "manifest",
    })
  })

  it("pins a version through CONFIG_VERSION while current points elsewhere", async () => {
    const profile = configProfile()
    profile.versions["0.0.1"] = {
      ...profile.versions["0.0.2"],
      l1RpcUrl: "https://pinned.staging.example/rpc",
    } as (typeof profile.versions)["0.0.2"]

    const fetchImpl = vi.fn(bothDocuments(profile))
    const config = await resolveProfileConfig(env({ CONFIG_VERSION: "0.0.1" }), { fetchImpl })

    expect(fetchImpl.mock.calls[0][0]).toBe("https://config.example/profiles/v5/0.0.1.json")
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

  it("resolves mainnet like any tier", async () => {
    const profile = configProfile({ top: { network: "mainnet" }, shared: { l1ChainId: 1 } })
    const manifest = oxideManifest({ entry: { chainId: "1" } })

    const config = await resolveProfileConfig(env({ NETWORK: "mainnet" }), {
      fetchImpl: bothDocuments(profile, manifest),
    })

    expect(config.chainId).toBe(1n)
    expect(config.registry).toBe(MANIFEST_ENTRY.nameRegistry)
  })

  it("refuses a mainnet manifest off the profile's pinned sha", async () => {
    const profile = configProfile({ top: { network: "mainnet" }, shared: { l1ChainId: 1 } })
    const manifest = oxideManifest({ entry: { chainId: "1", gitSha: "f".repeat(40) } })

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

  it.each([
    ["registry", { nameRegistry: undefined }, /registry/],
    ["a zero registry", { nameRegistry: `0x${"0".repeat(40)}` }, /registry/],
  ])("refuses a manifest missing %s, naming the field", async (_label, entry, pattern) => {
    await expect(
      resolveProfileConfig(env(), {
        fetchImpl: bothDocuments(configProfile(), oxideManifest({ entry })),
      }),
    ).rejects.toThrow(pattern)
  })

  it("refuses when the profile and manifest disagree about the chain", async () => {
    const manifest = oxideManifest({ entry: { chainId: "1" } })

    await expect(
      resolveProfileConfig(env(), { fetchImpl: bothDocuments(configProfile(), manifest) }),
    ).rejects.toThrow(/disagrees with oxide manifest chainId/)
  })

  it("refuses a malformed non-zero controller rather than carrying it into typed-data signing", async () => {
    await expect(
      resolveProfileConfig(env(), {
        fetchImpl: bothDocuments(
          configProfile(),
          oxideManifest({ entry: { registrationController: "0xnot-an-address" } }),
        ),
      }),
    ).rejects.toThrow(/registrationController/)
  })

  it("carries the manifest's accountFactory, the factory the wallet predicts its OxideAccount against", async () => {
    const config = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(),
      readRegistrationController: noController,
    })
    expect(config.accountFactory).toBe(MANIFEST_ENTRY.accountFactory)
  })

  it.each([
    ["absent", undefined],
    ["oxide's zero placeholder", `0x${"0".repeat(40)}`],
  ])("leaves accountFactory unset when the manifest's is %s", async (_label, value) => {
    const config = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(
        configProfile(),
        oxideManifest({ entry: { accountFactory: value } }),
      ),
      readRegistrationController: noController,
    })
    expect(config.accountFactory).toBeUndefined()
  })

  it("refuses a malformed non-zero accountFactory rather than predicting against it", async () => {
    await expect(
      resolveProfileConfig(env(), {
        fetchImpl: bothDocuments(
          configProfile(),
          oxideManifest({ entry: { accountFactory: "0xnot-an-address" } }),
        ),
        readRegistrationController: noController,
      }),
    ).rejects.toThrow(/accountFactory/)
  })

  it("reports VERSION_NOT_FOUND only for an explicit override", async () => {
    await expect(
      resolveProfileConfig(env({ CONFIG_VERSION: "0.0.9" }), { fetchImpl: bothDocuments() }),
    ).rejects.toThrow(/version "0.0.9" is not in profile/)
  })
})

describe("generation profile identity", () => {
  const profile = configProfile()
  const checksum = createHash("sha256").update(JSON.stringify(profile)).digest("hex")
  const generation = {
    ACCOUNT_DATABASE_SCHEMA: "account_fresh",
    CONFIG_PROFILE_SHA256: checksum,
    CONFIG_VERSION: profile.current,
  }
  it.each(["CONFIG_PROFILE_SHA256", "CONFIG_VERSION"])(
    "requires %s before fetching",
    async (field) => {
      const fetchImpl = vi.fn()
      await expect(
        resolveProfileConfig(env({ ...generation, [field]: undefined }), { fetchImpl }),
      ).rejects.toThrow(field)
      expect(fetchImpl).not.toHaveBeenCalled()
    },
  )
  it("does not read a manifest after changed profile bytes", async () => {
    const fetchImpl = vi.fn(bothDocuments({ ...profile, current: "changed" }))
    await expect(resolveProfileConfig(env(generation), { fetchImpl })).rejects.toThrow(
      "checksum differs",
    )
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
  it("rejects a generation seed-domain override that differs from the profile deployment", async () => {
    await expect(
      resolveProfileConfig(env({ ...generation, ENS_DOMAIN: "other.eth" }), {
        fetchImpl: bothDocuments(),
      }),
    ).rejects.toThrow("seed domain")
    const resolved = await resolveProfileConfig(
      env({ ...generation, ENS_DOMAIN: MANIFEST_ENTRY.ensDomain }),
      { fetchImpl: bothDocuments() },
    )
    expect(resolved.provenance.ensDomain).toBe(MANIFEST_ENTRY.ensDomain)
  })
  it("reports the pin while exposing independently resolved manifest targets", async () => {
    const registry = `0x${"45".repeat(20)}`
    const resolved = await resolveProfileConfig(env(generation), {
      fetchImpl: bothDocuments(profile, oxideManifest({ entry: { nameRegistry: registry } })),
    })
    expect(resolved.provenance.profileSha256).toBe(checksum)
    expect(resolved.provenance.versionId).toBe(profile.current)
    expect(resolved.registry).toBe(registry)
  })
})
