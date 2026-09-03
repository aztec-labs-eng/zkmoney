/**
 * `config.ts` reads its `EXPO_PUBLIC_*` vars at module scope, so every case sets env, resets the
 * module registry and re-imports — the same shape as config.releaseMode.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { GENERATIONS } from "@obsidion/core/constants"

vi.mock("expo-device", () => ({ isDevice: false }))
vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: { BENCHMARK_BUILD: "false" } } },
}))
vi.mock("@obsidion/sdk", () => ({
  AZTEC_NODE_URL: "http://localhost:8080",
  L1_RPC_URL: { LOCAL: "http://localhost:8545", MAINNET: "https://eth-mainnet.example" },
  Network: { SANDBOX: "sandbox", TESTNET: "testnet", MAINNET: "mainnet" },
  SERVICE_PORTS: { configService: 8083 },
  TESTNET_NODE_URL: "https://testnet.example",
  readTimingBenchFlag: () => false,
}))

const PROFILE_URL = "http://localhost:8083/profiles/sandbox.json"
const CLASS_ID = `0x${"11".repeat(32)}`
const FACTORY = `0x${"ab".repeat(20)}`
const GIT_SHA = "3e22bc848458039c94b406de93075581e00177e5"
const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"
const CANONICAL_ROLLUP = String(GENERATIONS.find((g) => g.status === "canonical")!.version)

type Json = Record<string, unknown>

/**
 * A sandbox-shaped document: expiring, localhost everywhere. Overrides are merged at the top level
 * so a case can flip network without restating the rest.
 */
function sandboxProfile(overrides: Json = {}): Json {
  return {
    profileId: "sandbox",
    network: "sandbox",
    publishedAt: "2026-08-12T00:00:00Z",
    expiresAt: "2126-08-12T00:00:00Z",
    shared: {
      l1ChainId: 31337,
      xmtpEnv: "local",
      rollupVersion: CANONICAL_ROLLUP,
    },
    current: "0.0.1",
    versions: {
      "0.0.1": {
        schemaVersion: "1",
        deployedAt: "2026-08-12T00:00:00Z",
        nodeUrl: "http://localhost:8080",
        l1RpcUrl: "http://localhost:8545",
        accountServiceUrl: "http://localhost:5060",
        zkmoneyApiUrl: "http://localhost:5070",
        paylinkDomain: "http://localhost:5173",
        oxide: {
          manifestUrl: "http://localhost:8083/oxide/sandbox.json",
          portal: PORTAL,
          expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
        },
        contracts: {
          accountFactory: { address: FACTORY },
          sponsorFPC: { address: CLASS_ID, classId: CLASS_ID },
        },
      },
    },
    ...overrides,
  }
}

function testnetProfile(version: Json = {}, overrides: Json = {}): Json {
  return {
    profileId: "staging-v5",
    network: "testnet",
    publishedAt: "2026-08-12T00:00:00Z",
    shared: {
      l1ChainId: 11155111,
      xmtpEnv: "dev",
      rollupVersion: CANONICAL_ROLLUP,
    },
    current: "0.0.1",
    versions: {
      "0.0.1": {
        schemaVersion: "1",
        deployedAt: "2026-08-12T00:00:00Z",
        nodeUrl: "https://node.example",
        l1RpcUrl: "https://l1.example",
        accountServiceUrl: "https://account.example",
        zkmoneyApiUrl: "https://api.example",
        paylinkDomain: "https://paylink.example",
        oxide: {
          manifestUrl: "https://oxide.example/staging.json",
          portal: PORTAL,
          expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
        },
        contracts: {
          accountFactory: { address: FACTORY },
          sponsorFPC: { address: CLASS_ID, classId: CLASS_ID },
        },
        ...version,
      },
    },
    ...overrides,
  }
}

function fetchServing(doc: Json, status = 200): typeof fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => doc,
  })) as unknown as typeof fetch
}

function setDev(value: boolean): void {
  ;(globalThis as Record<string, unknown>).__DEV__ = value
}

const PROFILE_ENV_KEYS = [
  "EXPO_PUBLIC_CONFIG_PROFILE_URL",
  "EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID",
  "EXPO_PUBLIC_NETWORK",
  "EXPO_PUBLIC_OXIDE_ENV",
  "EXPO_PUBLIC_OXIDE_PORTAL",
  "EXPO_PUBLIC_OXIDE_MANIFEST_URL",
  "EXPO_PUBLIC_DEV_MACHINE_IP",
  "EXPO_PUBLIC_NODE_URL_MAINNET",
  "EXPO_PUBLIC_L1_RPC_URL_MAINNET",
  "EXPO_PUBLIC_ACCOUNT_SERVICE_URL",
  "EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET",
  "EXPO_PUBLIC_OXIDE_PORTAL_MAINNET",
  "EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET",
] as const

const ORIGINAL: Record<string, string | undefined> = {}

async function loadBoot() {
  const config = await import("../src/config")
  const boot = await import("../src/boot/profileBoot")
  return { ...boot, config }
}

describe("mobile profile boot", () => {
  beforeEach(() => {
    vi.resetModules()
    for (const key of PROFILE_ENV_KEYS) ORIGINAL[key] = process.env[key]
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    delete process.env.EXPO_PUBLIC_OXIDE_ENV
    delete process.env.EXPO_PUBLIC_OXIDE_PORTAL
    setDev(true)
  })

  afterEach(() => {
    for (const key of PROFILE_ENV_KEYS) {
      const original = ORIGINAL[key]
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    }
    delete (globalThis as Record<string, unknown>).__DEV__
  })

  function armSandbox(): void {
    process.env.EXPO_PUBLIC_NETWORK = "sandbox"
    process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL = PROFILE_URL
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "sandbox"
  }

  it("resolves the snapshot and the node URL from the live version", async () => {
    armSandbox()
    const { resolveProfileBoot } = await loadBoot()

    const boot = await resolveProfileBoot({
      fetchImpl: fetchServing(sandboxProfile()),
      isDev: true,
    })

    expect(boot).not.toBeNull()
    expect(boot!.versionId).toBe("0.0.1")
    expect(boot!.nodeUrl).toBe("http://localhost:8080")
    expect(boot!.snapshot.contracts.sponsorFPC?.classId).toBe(CLASS_ID)
  })

  it("localizes the profile URL, the node URL and the manifest URL for a physical device", async () => {
    armSandbox()
    process.env.EXPO_PUBLIC_DEV_MACHINE_IP = "192.168.1.50"
    vi.doMock("expo-device", () => ({ isDevice: true }))
    const { resolveProfileBoot, config } = await loadBoot()
    const doc = sandboxProfile()
    const fetchImpl = vi.fn(fetchServing(doc))

    const boot = await resolveProfileBoot({ fetchImpl, isDev: true })

    expect(config.CONFIG_PROFILE_URL).toBe("http://192.168.1.50:8083/profiles/sandbox.json")
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("http://192.168.1.50:8083/profiles/sandbox.json")
    expect(boot!.nodeUrl).toBe("http://192.168.1.50:8080")
    expect(boot!.oxideProfile.manifestUrl).toBe("http://192.168.1.50:8083/oxide/sandbox.json")
    expect(boot!.profile.versions["0.0.1"]!.nodeUrl).toBe("http://localhost:8080")
    expect(boot!.profile.versions["0.0.1"]!.oxide.manifestUrl).toBe(
      "http://localhost:8083/oxide/sandbox.json",
    )
  })

  it("serves ONE oxide pointer to the accessor, the snapshot and the provider option", async () => {
    armSandbox()
    const { resolveProfileBoot, config } = await loadBoot()

    const boot = await resolveProfileBoot({
      fetchImpl: fetchServing(sandboxProfile()),
      isDev: true,
    })

    expect(boot!.oxideProfile.manifestUrl).toBe("http://localhost:8083/oxide/sandbox.json")
    expect(boot!.snapshot.oxide).toBe(boot!.oxideProfile)
    // Resolution is pure; the boot gate installs the winner once it commits to mounting it, so an
    // abandoned attempt cannot leave its pointer behind the winner's.
    config.setOxideEnvProfile(boot!.oxideProfile)
    expect(config.getOxideEnvProfile()).toBe(boot!.oxideProfile)
  })

  it("an explicitly-set oxide selector + portal still wins over the version", async () => {
    armSandbox()
    process.env.EXPO_PUBLIC_OXIDE_ENV = "local"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "http://localhost:9999/oxide/sandbox.json"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    const { resolveProfileBoot, config } = await loadBoot()

    const boot = await resolveProfileBoot({
      fetchImpl: fetchServing(sandboxProfile()),
      isDev: true,
    })

    expect(boot!.oxideProfile).toBe(config.OXIDE_ENV_OVERRIDE)
    expect(boot!.oxideProfile.manifestUrl).toBe("http://localhost:9999/oxide/sandbox.json")
    expect(config.getOxideEnvProfile()).toBe(boot!.oxideProfile)
    expect(boot!.snapshot.oxide).toBe(boot!.oxideProfile)
  })

  it("a selector without a portal takes the version's pointer", async () => {
    armSandbox()
    process.env.EXPO_PUBLIC_OXIDE_ENV = "local"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "http://localhost:9999/oxide/sandbox.json"
    const { resolveProfileBoot, config } = await loadBoot()

    const boot = await resolveProfileBoot({
      fetchImpl: fetchServing(sandboxProfile()),
      isDev: true,
    })

    expect(config.OXIDE_ENV_OVERRIDE).toBeUndefined()
    expect(boot!.oxideProfile.manifestUrl).toBe("http://localhost:8083/oxide/sandbox.json")
    expect(boot!.oxideProfile.portal).toBe(PORTAL)
  })

  it("no profile URL is fatal — nothing fetched, the accessor stays unseeded", async () => {
    process.env.EXPO_PUBLIC_NETWORK = "testnet"
    const { resolveProfileBoot, config } = await loadBoot()
    const fetchImpl = vi.fn(fetchServing(sandboxProfile()))

    await expect(resolveProfileBoot({ fetchImpl, isDev: true })).rejects.toThrow(
      /EXPO_PUBLIC_CONFIG_PROFILE_URL/,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(config.PROFILE_MODE).toBe(false)
    expect(() => config.getOxideEnvProfile()).toThrow(/No oxide manifest pointer is resolved/)
  })

  it("a profile URL with no expected id is fatal", async () => {
    armSandbox()
    delete process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID
    const { resolveProfileBoot } = await loadBoot()

    await expect(
      resolveProfileBoot({ fetchImpl: fetchServing(sandboxProfile()), isDev: true }),
    ).rejects.toThrow(/expected profile id is required/)
  })

  it("an expected id with no URL still fails for the missing URL", async () => {
    process.env.EXPO_PUBLIC_NETWORK = "testnet"
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "testnet"
    const { resolveProfileBoot, config } = await loadBoot()

    expect(config.PROFILE_MODE).toBe(false)
    await expect(resolveProfileBoot({ isDev: true })).rejects.toThrow(
      /EXPO_PUBLIC_CONFIG_PROFILE_URL/,
    )
  })

  it("a profile for another network is fatal", async () => {
    armSandbox()
    const { resolveProfileBoot, config } = await loadBoot()
    const testnetDoc = testnetProfile({}, { profileId: "sandbox" })

    await expect(
      resolveProfileBoot({ fetchImpl: fetchServing(testnetDoc), isDev: true }),
    ).rejects.toThrow(/is for network "testnet" but this build is on "sandbox"/)
    expect(() => config.getOxideEnvProfile()).toThrow(/No oxide manifest pointer is resolved/)
  })

  it("a fetch failure is fatal — nothing is seeded", async () => {
    armSandbox()
    const { resolveProfileBoot } = await loadBoot()
    const fetchImpl = (async () => {
      throw new Error("connection refused")
    }) as unknown as typeof fetch

    await expect(resolveProfileBoot({ fetchImpl, isDev: true })).rejects.toThrow(
      /profile fetch failed/,
    )
  })

  it("a wrong-identity profile is fatal", async () => {
    armSandbox()
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "sandbox-preview"
    const { resolveProfileBoot } = await loadBoot()

    await expect(
      resolveProfileBoot({ fetchImpl: fetchServing(sandboxProfile()), isDev: true }),
    ).rejects.toThrow(/identifies as "sandbox" but this build expects "sandbox-preview"/)
  })

  it("a release binary refuses the sandbox manifest a dev build accepts", async () => {
    armSandbox()
    const { resolveProfileBoot } = await loadBoot()

    await expect(
      resolveProfileBoot({ fetchImpl: fetchServing(sandboxProfile()), isDev: true }),
    ).resolves.not.toBeNull()
    // The guard that keeps a local manifest out of a released app — web's e2e runs a production
    // bundle against exactly this document, so the dev arm must keep resolving.
    await expect(
      resolveProfileBoot({ fetchImpl: fetchServing(sandboxProfile()), isDev: false }),
    ).rejects.toThrow(/sandbox manifest must never ship/)
  })

  it("a release tier refuses a profile pointing at dev.json", async () => {
    process.env.EXPO_PUBLIC_NETWORK = "testnet"
    process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL = "https://config.example/profiles/staging-v5.json"
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "staging-v5"
    const { resolveProfileBoot } = await loadBoot()
    const doc = testnetProfile({
      oxide: {
        manifestUrl: "https://oxide.example/dev.json",
        portal: PORTAL,
        expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
      },
    })

    await expect(
      resolveProfileBoot({ fetchImpl: fetchServing(doc), isDev: false }),
    ).rejects.toThrow(/must never ship in a released binary/)
  })

  it("a mainnet document cannot supply the pointer its own same-sha pin is checked against", async () => {
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_L1_RPC_URL_MAINNET = "https://mainnet-l1.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL = "https://config.example/profiles/mainnet.json"
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "mainnet"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/frozen.json"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL_MAINNET = PORTAL
    process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET = GIT_SHA
    setDev(false)
    const { resolveProfileBoot } = await loadBoot()
    // A document naming its own manifest AND the sha that manifest will report would make the
    // same-sha gate confirm itself. On mainnet the operator's pinned pair wins outright.
    const mainnet = testnetProfile(
      {
        oxide: {
          manifestUrl: "https://oxide.example/attacker.json",
          portal: PORTAL,
          expectedGitSha: `${"b".repeat(40)}`,
          expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
        },
      },
      {
        profileId: "mainnet",
        network: "mainnet",
        shared: { l1ChainId: 1, xmtpEnv: "production", rollupVersion: CANONICAL_ROLLUP },
      },
    )

    await expect(
      resolveProfileBoot({ fetchImpl: fetchServing(mainnet), isDev: false }),
    ).rejects.toThrow(/must name the manifest this build pins/)
  })

  it("a mainnet profile build boots without the baked node url, but still pins the frozen oxide manifest", async () => {
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_L1_RPC_URL_MAINNET = "https://mainnet-l1.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL = "https://config.example/profiles/mainnet.json"
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "mainnet"
    // The frozen v4 exit reads the BAKED pointer and no version can supply it, so mainnet still
    // demands it even here — only the node URL stands down for the version.
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/frozen.json"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL_MAINNET = PORTAL
    process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET = GIT_SHA
    setDev(false)
    const { resolveProfileBoot, config } = await loadBoot()
    const mainnet = testnetProfile(
      {
        oxide: {
          manifestUrl: "https://oxide.example/frozen.json",
          portal: PORTAL,
          expectedGitSha: GIT_SHA,
          expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
        },
      },
      {
        profileId: "mainnet",
        network: "mainnet",
        shared: { l1ChainId: 1, xmtpEnv: "production", rollupVersion: CANONICAL_ROLLUP },
      },
    )

    expect(config.OXIDE_ENV_OVERRIDE?.manifestUrl).toBe("https://oxide.example/frozen.json")
    const boot = await resolveProfileBoot({ fetchImpl: fetchServing(mainnet), isDev: false })

    expect(boot!.nodeUrl).toBe("https://node.example")
    expect(boot!.oxideProfile.manifestUrl).toBe("https://oxide.example/frozen.json")
    expect(boot!.oxideProfile.portal).toBe(PORTAL)
    expect(boot!.oxideProfile.expectedGitSha).toBe(GIT_SHA)
  })

  it("a mainnet document naming another portal in the pinned manifest is refused", async () => {
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_L1_RPC_URL_MAINNET = "https://mainnet-l1.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL = "https://config.example/profiles/mainnet.json"
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "mainnet"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/frozen.json"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL_MAINNET = PORTAL
    process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET = GIT_SHA
    setDev(false)
    const { resolveProfileBoot } = await loadBoot()
    const mainnet = testnetProfile(
      {
        oxide: {
          manifestUrl: "https://oxide.example/frozen.json",
          portal: `0x${"ee".repeat(20)}`,
          expectedGitSha: GIT_SHA,
          expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
        },
      },
      {
        profileId: "mainnet",
        network: "mainnet",
        shared: { l1ChainId: 1, xmtpEnv: "production", rollupVersion: CANONICAL_ROLLUP },
      },
    )

    await expect(
      resolveProfileBoot({ fetchImpl: fetchServing(mainnet), isDev: false }),
    ).rejects.toThrow(/must name the manifest this build pins/)
  })

  it("a mainnet build refuses to start without the frozen oxide manifest pointer", async () => {
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_L1_RPC_URL_MAINNET = "https://mainnet-l1.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL = "https://config.example/profiles/mainnet.json"
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "mainnet"
    setDev(false)

    // Absent, the exit falls back to the frozen generation's staging address-registry and would
    // resolve another deployment's enclave — so a profile URL must not excuse it.
    await expect(loadBoot()).rejects.toThrow(/OXIDE_MANIFEST_URL_MAINNET/)
  })

  it("a vkey hash the profile disagrees with is reported, not fatal", async () => {
    armSandbox()
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const { resolveProfileBoot } = await loadBoot()
    const served = `0x${"cd".repeat(32)}`
    const doc = sandboxProfile()
    ;(doc.versions as Json)["0.0.1"] = {
      ...((doc.versions as Json)["0.0.1"] as Json),
      vkeys: { zkJwtVkeyHash: served },
    }

    const boot = await resolveProfileBoot({ fetchImpl: fetchServing(doc), isDev: true })

    expect(boot!.zkJwtVkeySkew).toBe(true)
    expect(error).toHaveBeenCalledWith(expect.stringContaining(served))
    error.mockRestore()
  })
})
