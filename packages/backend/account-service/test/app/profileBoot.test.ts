import { describe, expect, it, vi } from "vitest"
import { resolveProfileConfig as resolveWith } from "../../src/profileBoot.js"
import {
  PAYLINK_DIRECT_CLASS_ID,
  PAYLINK_EMAIL_CLASS_ID,
  configProfile,
  routedFetch,
} from "../fixtures/configProfile.js"
import { MANIFEST_ENTRY, oxideManifest } from "../fixtures/oxideManifest.js"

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
const WITHDRAWAL_FEE = 10n ** 17n
// Nor does the executor fee read: each case boots on this answer unless it names its own.
const resolveProfileConfig = (...[bootEnv, deps]: Parameters<typeof resolveWith>) =>
  resolveWith(bootEnv, { readWithdrawalFee: async () => WITHDRAWAL_FEE, ...deps })
const ONCHAIN_CONTROLLER = "0x5E10F73e7a4E7c319C5916249Fa0dD3152EE508B" as const
const PINNED_DIRECT_CLASS_ID = `0x${"1".repeat(64)}`
const PINNED_EMAIL_CLASS_ID = `0x${"2".repeat(64)}`
const PINNED_PORTAL = "0x7777777777777777777777777777777777777777"
const PINNED_L2_TOKEN = `0x${"3".repeat(64)}`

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
    const current = profile.versions["0.0.2"]
    profile.versions["0.0.1"] = {
      ...current,
      nodeUrl: "https://pinned-node.staging.example",
      l1RpcUrl: "https://pinned.staging.example/rpc",
      oxide: { ...current.oxide, portal: PINNED_PORTAL },
      contracts: {
        ...current.contracts,
        paylinkDirect: { classId: PINNED_DIRECT_CLASS_ID },
        paylinkEmail: { classId: PINNED_EMAIL_CLASS_ID },
      },
    } as typeof current
    const manifest = oxideManifest()
    manifest.deployments.push({
      ...MANIFEST_ENTRY,
      label: "v5-pinned",
      portal: PINNED_PORTAL,
      l2Token: PINNED_L2_TOKEN,
    })

    const fetchImpl = vi.fn(bothDocuments(profile, manifest))
    const config = await resolveProfileConfig(env({ CONFIG_VERSION: "0.0.1" }), { fetchImpl })

    expect(fetchImpl.mock.calls[0][0]).toBe("https://config.example/profiles/v5/0.0.1.json")
    expect(config.provenance.versionId).toBe("0.0.1")
    expect(config.nodeUrl).toBe("https://pinned-node.staging.example")
    expect(config.l1RpcUrl).toBe("https://pinned.staging.example/rpc")
    // The token is the entry for the pinned version's portal, not current's.
    expect(config.l2Token).toBe(PINNED_L2_TOKEN)
    expect(config.paylinkDirectClassId).toBe(PINNED_DIRECT_CLASS_ID)
    expect(config.paylinkEmailClassId).toBe(PINNED_EMAIL_CLASS_ID)
  })

  it("carries the current version's nodeUrl and its deployment's l2Token", async () => {
    const config = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(),
      readRegistrationController: noController,
    })

    expect(config.nodeUrl).toBe("https://node.staging.example")
    expect(config.l2Token).toBe(MANIFEST_ENTRY.l2Token)
  })

  it("carries the resolved version's paylinkDirect and paylinkEmail class ids", async () => {
    const config = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(),
      readRegistrationController: noController,
    })

    expect(config.paylinkDirectClassId).toBe(PAYLINK_DIRECT_CLASS_ID)
    expect(config.paylinkEmailClassId).toBe(PAYLINK_EMAIL_CLASS_ID)
  })

  it("boots without paylink class ids when the version states no paylink entries", async () => {
    const profile = configProfile({
      version: { contracts: { oidcKeyRegistry: { classId: `0x${"b".repeat(64)}` } } },
    })

    const config = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(profile),
      readRegistrationController: noController,
    })

    expect(config.paylinkDirectClassId).toBeUndefined()
    expect(config.paylinkEmailClassId).toBeUndefined()
  })

  it("carries the version's reviewed artifact manifest without fetching it", async () => {
    const sha = "c".repeat(64)
    const profile = configProfile({ version: { artifactManifestSha256: sha } })
    const fetchImpl = vi.fn(bothDocuments(profile))

    const config = await resolveProfileConfig(env(), {
      fetchImpl,
      readRegistrationController: noController,
    })

    expect(config.artifactManifest).toEqual({
      profileUrl: PROFILE_URL,
      profileId: "staging-v5",
      versionId: "0.0.2",
      expectedSha256: sha,
    })
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes("/artifacts/"))).toBe(false)
  })
})

describe("resolveProfileConfig — withdrawal fee", () => {
  it("reads the pinned deployment executor's fee on the version's L1", async () => {
    const readWithdrawalFee = vi.fn(async () => WITHDRAWAL_FEE)
    const config = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(),
      readWithdrawalFee,
    })

    expect(config.withdrawalFee).toBe(WITHDRAWAL_FEE)
    expect(readWithdrawalFee).toHaveBeenCalledWith(
      MANIFEST_ENTRY.plainWithdrawalExecutor,
      "https://sepolia.staging.example/rpc",
      11155111n,
    )
  })

  it("boots without a fee when the read fails or the deployment names no executor", async () => {
    const failed = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(),
      readWithdrawalFee: async () => Promise.reject(new Error("rpc down")),
    })
    expect(failed.withdrawalFee).toBeUndefined()

    const readWithdrawalFee = vi.fn(async () => WITHDRAWAL_FEE)
    const none = await resolveProfileConfig(env(), {
      fetchImpl: bothDocuments(
        configProfile(),
        oxideManifest({ entry: { plainWithdrawalExecutor: undefined } }),
      ),
      readWithdrawalFee,
    })
    expect(none.withdrawalFee).toBeUndefined()
    expect(readWithdrawalFee).not.toHaveBeenCalled()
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

  it("boots with a mainnet manifest off the profile's recorded SHA", async () => {
    const profile = configProfile({ top: { network: "mainnet" }, shared: { l1ChainId: 1 } })
    const manifest = oxideManifest({ entry: { chainId: "1", gitSha: "f".repeat(40) } })

    const config = await resolveProfileConfig(env({ NETWORK: "mainnet" }), {
      fetchImpl: bothDocuments(profile, manifest),
    })

    expect(config.chainId).toBe(1n)
    expect(config.registry).toBe(MANIFEST_ENTRY.nameRegistry)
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
    ["l2Token", { l2Token: undefined }, /l2Token is missing or malformed/],
    ["a malformed l2Token", { l2Token: "0x1234" }, /l2Token is missing or malformed/],
  ])("refuses a manifest missing %s, naming the field", async (_label, entry, pattern) => {
    await expect(
      resolveProfileConfig(env(), {
        fetchImpl: bothDocuments(configProfile(), oxideManifest({ entry })),
      }),
    ).rejects.toThrow(pattern)
  })

  it("refuses a profile version without a nodeUrl", async () => {
    const profile = configProfile({ version: { nodeUrl: undefined } })

    await expect(
      resolveProfileConfig(env(), { fetchImpl: bothDocuments(profile) }),
    ).rejects.toThrow(/nodeUrl/)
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
