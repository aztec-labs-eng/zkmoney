// @vitest-environment node
/**
 * The boot bridge: `VITE_CONFIG_PROFILE_URL` picks between profile mode and the address-registry
 * boot, and the config it seeds is what every synchronous `getConfig()` consumer reads.
 */
import { ZKJWT_VKEY_HASH } from "@obsidion/core/constants"
import { afterEach, describe, expect, it, vi } from "vitest"
import { getConfig, loadConfig, resolveBootConfig } from "../src/config/env"
import { analyticsUrl } from "../src/lib/analytics"

const PROFILE_URL = "http://localhost:8083/profiles/sandbox.json"
const PROFILE_ENV = {
  VITE_CONFIG_PROFILE_URL: PROFILE_URL,
  VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
}

const F32 = (n: number) => "0x" + n.toString(16).padStart(64, "0")

/** What `sandbox-up.sh` generates: expiring, localhost endpoints, one canonical version. */
function sandboxProfile() {
  return {
    schemaVersion: "1",
    profileId: "sandbox",
    network: "sandbox",
    publishedAt: "2026-08-12T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    canonical: "v5",
    shared: {
      l1ChainId: 31337,
      xmtpEnv: "local",
    },
    versions: {
      v5: {
        rollupVersion: "1821665230",
        nodeUrl: "http://profile-node.test",
        l1RpcUrl: "http://profile-l1.test",
        accountServiceUrl: "http://profile-account.test",
        zkmoneyApiUrl: "http://profile-analytics.test",
        paylinkDomain: "http://profile-paylink.test",
        oxide: { manifestUrl: "http://profile-oxide.test/sandbox.json", stack: "v5" },
        contracts: {
          accountFactory: { address: "0x2c5eabc1c0ff859900efbe47a55e8f171d6ac001" },
          alphaAccount: { address: F32(2), classId: F32(102) },
          paylinkDirect: { classId: F32(106) },
        },
        vkeys: { zkJwtVkeyHash: ZKJWT_VKEY_HASH },
      },
    },
  }
}

/** A mainnet document: every endpoint https, no expiry. */
function mainnetProfile() {
  const profile = sandboxProfile() as Record<string, any>
  profile.profileId = "mainnet"
  profile.network = "mainnet"
  delete profile.expiresAt
  // Mainnet refuses a pointer with no same-sha pin, so the fixture has to carry one.
  profile.versions.v5.oxide = { ...profile.versions.v5.oxide, expectedGitSha: "a".repeat(40) }
  profile.shared = { ...profile.shared, l1ChainId: 1 }
  profile.versions.v5 = {
    ...profile.versions.v5,
    nodeUrl: "https://node.example",
    l1RpcUrl: "https://l1.example",
    accountServiceUrl: "https://account.example",
    zkmoneyApiUrl: "https://api.example",
    paylinkDomain: "https://paylink.example",
  }
  profile.versions.v5.oxide.manifestUrl = "https://manifest.example/prod.json"
  return profile
}

/** Mainnet refuses to build without screening, and bakes no oxide profile of its own. */
const MAINNET_ENV = {
  VITE_NETWORK: "mainnet",
  VITE_OXIDE_MANIFEST_URL: "https://example.test/prod.json",
  VITE_OXIDE_VERSION: "v5",
  VITE_PREDICATE_API_KEY: "key",
  VITE_PREDICATE_VERIFICATION_HASH: "x-managed-policy-abc",
  VITE_PREDICATE_CHAIN: "ethereum",
}

function serve(document: unknown, status = 200) {
  return vi.fn(async () => ({
    ok: status < 400,
    status,
    json: async () => document,
  })) as unknown as typeof fetch
}

function boot(env: Record<string, string | undefined>, fetchImpl: typeof fetch) {
  return resolveBootConfig({ env, fetchImpl })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("registry mode", () => {
  it("seeds today's config and options, and never fetches", async () => {
    const fetchImpl = serve(sandboxProfile())
    const result = await boot({}, fetchImpl)

    expect(result.config).toEqual(loadConfig({}))
    expect(result.contractServiceOptions).toEqual({
      useHardcodedArtifact: true,
      addressRegistryURL: "http://localhost:8082/addresses/latest.json",
      oxideEnvProfile: { manifestUrl: "http://localhost:8082/oxide/sandbox.json", version: "v4" },
    })
    expect(result.zkJwtVkeySkew).toBe(false)
    expect(getConfig()).toBe(result.config)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("an expected profile id alone stays inert — unsetting the URL is the revert", async () => {
    const fetchImpl = serve(sandboxProfile())
    const result = await boot({ VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox" }, fetchImpl)

    expect(result.contractServiceOptions.source).toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe("profile mode", () => {
  it("seeds the version + shared endpoints and hands the provider the snapshot", async () => {
    const result = await boot(PROFILE_ENV, serve(sandboxProfile()))

    expect(result.config.nodeUrl).toBe("http://profile-node.test")
    expect(result.config.l1RpcUrl).toBe("http://profile-l1.test")
    expect(result.config.accountServiceUrl).toBe("http://profile-account.test")
    expect(result.config.xmtpEnv).toBe("local")
    expect(getConfig()).toBe(result.config)

    expect(result.contractServiceOptions.source).toBe("profile")
    expect(result.contractServiceOptions.config?.contracts.paylinkDirect).toEqual({
      classId: F32(106),
    })
    // The registry is not a source in profile mode.
    expect(result.contractServiceOptions.addressRegistryURL).toBeUndefined()
  })

  it("an explicitly-set VITE_* still wins over the profile", async () => {
    const result = await boot(
      {
        ...PROFILE_ENV,
        VITE_NODE_URL: "http://env-node.test",
        VITE_L1_RPC_URL: "http://env-l1.test",
        VITE_ACCOUNT_SERVICE_URL: "http://env-account.test",
        VITE_XMTP_ENV: "production",
      },
      serve(sandboxProfile()),
    )

    expect(result.config.nodeUrl).toBe("http://env-node.test")
    expect(result.config.l1RpcUrl).toBe("http://env-l1.test")
    expect(result.config.accountServiceUrl).toBe("http://env-account.test")
    expect(result.config.xmtpEnv).toBe("production")
  })

  it("leaves the analytics endpoint alone", async () => {
    const result = await boot(PROFILE_ENV, serve(sandboxProfile()))

    // Read from `import.meta.env` at module scope, so the profile has no way to reach it.
    expect(analyticsUrl).toBeUndefined()
    expect(result.config).not.toHaveProperty("zkmoneyApiUrl")
  })

  it("makes the version pointer the one oxide authority", async () => {
    const result = await boot(PROFILE_ENV, serve(sandboxProfile()))

    const pointer = { manifestUrl: "http://profile-oxide.test/sandbox.json", version: "v5" }
    expect(result.config.oxideProfile).toEqual(pointer)
    expect(result.contractServiceOptions.oxideEnvProfile).toEqual(pointer)
    expect(result.contractServiceOptions.config?.oxide).toEqual(pointer)
  })

  it("VITE_OXIDE_* overrides the version pointer everywhere it is read", async () => {
    const result = await boot(
      { ...PROFILE_ENV, VITE_OXIDE_MANIFEST_URL: "http://env-oxide.test/dev.json" },
      serve(sandboxProfile()),
    )

    const overridden = { manifestUrl: "http://env-oxide.test/dev.json", version: "v5" }
    expect(result.config.oxideProfile).toEqual(overridden)
    expect(result.contractServiceOptions.oxideEnvProfile).toEqual(overridden)
  })
})

describe("boot failures are fatal — never a silent registry fallback", () => {
  it("a fetch failure", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("connection refused")
    }) as unknown as typeof fetch

    await expect(boot(PROFILE_ENV, fetchImpl)).rejects.toThrow(/profile fetch failed/)
  })

  it("a 404 — a torn-down profile", async () => {
    await expect(boot(PROFILE_ENV, serve({}, 404))).rejects.toThrow(/profile not found/)
  })

  it("a mainnet pointer with no same-sha pin", async () => {
    const env = { ...MAINNET_ENV, ...PROFILE_ENV, VITE_CONFIG_EXPECTED_PROFILE_ID: "mainnet" }
    const doc = mainnetProfile() as Record<string, any>
    delete doc.versions.v5.oxide.expectedGitSha

    await expect(boot(env, serve(doc))).rejects.toThrow(/no expectedGitSha/)
  })

  it("a mainnet document boots — the version supplies the pointer, the rollup gate stands down", async () => {
    // GENERATIONS is testnet-shaped, so mainnet skips the rollup binding rather than comparing
    // against the wrong number; the version supplies the oxide pointer loadConfig cannot bake.
    const env = { ...MAINNET_ENV, ...PROFILE_ENV, VITE_CONFIG_EXPECTED_PROFILE_ID: "mainnet" }
    const doc = mainnetProfile() as Record<string, any>
    doc.versions.v5.rollupVersion = "999999999"

    const result = await boot(env, serve(doc))
    expect(result.config.nodeUrl).toBe("https://node.example")
    expect(result.config.oxideProfile.expectedGitSha).toBe("a".repeat(40))
    expect(result.contractServiceOptions.source).toBe("profile")
  })

  it("an off-allowlist stream, even when the env is what supplies it", async () => {
    // The effective pointer is what gets validated — checking the version and then letting
    // VITE_OXIDE_* replace every checked field would gate nothing.
    const env = { ...PROFILE_ENV, VITE_OXIDE_VERSION: "vtest" }

    await expect(boot(env, serve(sandboxProfile()))).rejects.toThrow(/not parity-verified/)
  })

  it("a canonical version this build's runtime cannot speak", async () => {
    // Flipping `canonical` moves every client at once; a binary compiled against another rollup
    // must refuse rather than run the new version on the old protocol.
    const doc = sandboxProfile() as Record<string, any>
    doc.versions.v5.rollupVersion = "999999999"

    await expect(boot(PROFILE_ENV, serve(doc))).rejects.toThrow(/An app update is required/)
  })

  it("a document identifying as something else", async () => {
    const env = { ...PROFILE_ENV, VITE_CONFIG_EXPECTED_PROFILE_ID: "testnet" }

    await expect(boot(env, serve(sandboxProfile()))).rejects.toThrow(/identifies as "sandbox"/)
  })

  it("a profile URL with no expected id", async () => {
    const env = { VITE_CONFIG_PROFILE_URL: PROFILE_URL }

    await expect(boot(env, serve(sandboxProfile()))).rejects.toThrow(/expected profile id/)
  })
})

/**
 * `vercel-build-deploy.sh` writes every allow-listed key into `.env.production` whether or not the
 * operator set it, so a deployed bundle sees `""` where a test would naturally pass `undefined`.
 * That is the only shape production ever has, and it is the one that silently discarded the
 * profile's endpoints while every suite stayed green.
 */
describe("a deployed bundle's empty-string env", () => {
  const DEPLOYED = {
    ...PROFILE_ENV,
    VITE_NODE_URL: "",
    VITE_L1_RPC_URL: "",
    VITE_ACCOUNT_SERVICE_URL: "",
    VITE_REGISTRY_URL: "",
    VITE_OXIDE_MANIFEST_URL: "",
    VITE_OXIDE_VERSION: "",
  }

  it("takes the profile's endpoints, not the empty strings", async () => {
    const result = await boot(DEPLOYED, serve(sandboxProfile()))

    expect(result.config.nodeUrl).toBe("http://profile-node.test")
    expect(result.config.l1RpcUrl).toBe("http://profile-l1.test")
    expect(result.config.oxideProfile.manifestUrl).toBe("http://profile-oxide.test/sandbox.json")
  })

  it("still lets a genuinely-set var win", async () => {
    const result = await boot(
      { ...DEPLOYED, VITE_NODE_URL: "http://operator-node.test" },
      serve(sandboxProfile()),
    )

    expect(result.config.nodeUrl).toBe("http://operator-node.test")
  })
})

describe("degradations", () => {
  it("a profile for another network boots the registry path with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const profile = sandboxProfile() as Record<string, any>
    profile.network = "testnet"
    profile.shared.l1ChainId = 11155111
    // Every network but sandbox demands https, and this document must still parse.
    profile.versions.v5 = {
      ...profile.versions.v5,
      nodeUrl: "https://node.example",
      l1RpcUrl: "https://l1.example",
      accountServiceUrl: "https://account.example",
      zkmoneyApiUrl: "https://api.example",
      paylinkDomain: "https://paylink.example",
      oxide: { ...profile.versions.v5.oxide, manifestUrl: "https://manifest.example/staging.json" },
    }

    const result = await boot(PROFILE_ENV, serve(profile))

    expect(result.contractServiceOptions).toEqual({
      useHardcodedArtifact: true,
      addressRegistryURL: "http://localhost:8082/addresses/latest.json",
      oxideEnvProfile: { manifestUrl: "http://localhost:8082/oxide/sandbox.json", version: "v4" },
    })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('is for network "testnet"'))
  })

  it("vkey skew is reported and boot proceeds", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const profile = sandboxProfile()
    profile.versions.v5.vkeys.zkJwtVkeyHash = F32(7)

    const result = await boot(PROFILE_ENV, serve(profile))

    expect(result.zkJwtVkeySkew).toBe(true)
    expect(result.config.nodeUrl).toBe("http://profile-node.test")
    expect(error).toHaveBeenCalledWith(expect.stringContaining(F32(7)))
    expect(error).toHaveBeenCalledWith(expect.stringContaining(ZKJWT_VKEY_HASH))
  })
})
