/**
 * Tests for the release-mode runtime assertions in `config.ts`:
 *   1. refuses to load when `EXPO_PUBLIC_IS_TEST_ACCOUNT=true` AND `__DEV__=false`
 *   2. refuses to load a release build without a config-profile URL
 *   3. refuses to load a release build whose env-selected oxide manifest URL is
 *      dev.json (the repurposable dev manifest must never ship)
 *   4. refuses to load a release build with non-HTTPS non-enclave outbound
 *      URLs (ATS arbitrary-loads is on, so TLS must be enforced app-side)
 *   5. refuses account-service test mode outside private/local endpoints
 *
 * Re-imports `config.ts` per case via `vi.resetModules()`; mocks
 * `expo-device` so the unrelated `IS_SIMULATOR` constant doesn't blow
 * up. Each case sets `globalThis.__DEV__` and the env vars before
 * importing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("expo-device", () => ({
  isDevice: false,
}))

// `expo-constants` is read by the timing-bench guard; default to a
// non-benchmark build so that guard stays inert in these IS_TEST_ACCOUNT cases.
vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: { BENCHMARK_BUILD: "false" } } },
}))

// Stub the SDK exports config.ts pulls — these must resolve for the import
// to succeed. URLs are https so the release-mode HTTPS assertion passes by
// default; individual cases override env vars to exercise the guards.
// `readTimingBenchFlag` returns false so the timing-bench guard stays inert.
vi.mock("@obsidion/sdk", () => ({
  AZTEC_NODE_URL: "http://localhost:8080",
  L1_RPC_URL: { LOCAL: "http://localhost:8545", MAINNET: "https://eth-mainnet.example" },
  Network: { SANDBOX: "sandbox", TESTNET: "testnet", MAINNET: "mainnet" },
  SERVICE_PORTS: { configService: 8083 },
  TESTNET_NODE_URL: "https://testnet.example",
  // Honor the `override` arg: config.ts passes its env-selected pointer (or undefined,
  // where the profile's version supplies one), so the guards see exactly what the
  // runtime sees.
  readTimingBenchFlag: () => false,
}))

const ORIGINAL_ENV = process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT
const ORIGINAL_NETWORK = process.env.EXPO_PUBLIC_NETWORK

function setDev(value: boolean): void {
  ;(globalThis as Record<string, unknown>).__DEV__ = value
}

/** Release builds require the profile pair; set it so the guard under test is what fires. */
function setProfilePair(): void {
  process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL = "https://profiles.example/profiles/staging.json"
  process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "staging"
}

async function importConfig(): Promise<typeof import("../src/config")> {
  return import("../src/config")
}

const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"

describe("config.ts release-mode assertion", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    if (ORIGINAL_ENV === undefined) {
      delete process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT
    } else {
      process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = ORIGINAL_ENV
    }
    delete process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL
    delete process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE
    delete process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE
    delete process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL
    delete process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID
    delete process.env.EXPO_PUBLIC_OXIDE_ENV
    delete process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL
    delete process.env.EXPO_PUBLIC_OXIDE_PORTAL
    delete process.env.EXPO_PUBLIC_DEV_MACHINE_IP
    delete process.env.EXPO_PUBLIC_NODE_URL_MAINNET
    delete process.env.EXPO_PUBLIC_L1_RPC_URL_MAINNET
    delete process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET
    delete process.env.EXPO_PUBLIC_OXIDE_PORTAL_MAINNET
    delete process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET
    if (ORIGINAL_NETWORK === undefined) {
      delete process.env.EXPO_PUBLIC_NETWORK
    } else {
      process.env.EXPO_PUBLIC_NETWORK = ORIGINAL_NETWORK
    }
    delete (globalThis as Record<string, unknown>).__DEV__
  })

  it("does NOT throw: IS_TEST_ACCOUNT=false, __DEV__=true (dev prod-mode)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("does NOT throw: IS_TEST_ACCOUNT=false, __DEV__=false (release prod-mode)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    setProfilePair()
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("does NOT throw: IS_TEST_ACCOUNT=true, __DEV__=true (Maestro / dev test-mode)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "true"
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("THROWS: IS_TEST_ACCOUNT=true, __DEV__=false (release with test flag)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "true"
    setProfilePair()
    setDev(false)
    await expect(importConfig()).rejects.toThrow(
      /EXPO_PUBLIC_IS_TEST_ACCOUNT=true must not ship in a release build/,
    )
  })

  it("THROWS: release build without a config-profile URL", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    setDev(false)
    await expect(importConfig()).rejects.toThrow(
      /Release builds require EXPO_PUBLIC_CONFIG_PROFILE_URL/,
    )
  })

  it("does NOT throw: dev build without a config-profile URL (the boot gate handles it)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("release + no oxide selector → the profile's version supplies the pointer", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    setProfilePair()
    setDev(false)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE).toBeUndefined()
  })

  it("staging (explicit) → no env-selected pointer either", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "staging"
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE).toBeUndefined()
  })

  it("THROWS: a bare EXPO_PUBLIC_OXIDE_PORTAL has nothing to pin", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    setDev(true)
    await expect(importConfig()).rejects.toThrow(/has nothing to pin/)
  })

  it("THROWS: release build with a non-HTTPS non-enclave outbound URL", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "http://account.example"
    setProfilePair()
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/non-HTTPS outbound endpoints/)
  })

  it("does NOT throw: dev build with a non-HTTPS outbound URL (local dev)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "http://localhost:5050"
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("THROWS: release build with a non-HTTPS profile URL", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL = "http://profiles.example/profiles/staging.json"
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "staging"
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/non-HTTPS outbound endpoints/)
  })

  it("THROWS: release build with account-service test mode on a public URL", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE = "true"
    setProfilePair()
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/ACCOUNT_SERVICE_TEST_MODE/)
  })

  it("does NOT throw: release local-smoke build with account-service test mode on localhost", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "http://localhost:5060"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE = "true"
    setProfilePair()
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("dev selector + portal resolves the dev manifest pinned by portal", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "https://d1162cdsa8f9md.cloudfront.net/dev.json"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE).toEqual({
      manifestUrl: "https://d1162cdsa8f9md.cloudfront.net/dev.json",
      portal: PORTAL,
      expectedGitSha: undefined,
    })
  })

  it("THROWS: dev selector without a portal", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "https://d1162cdsa8f9md.cloudfront.net/dev.json"
    setDev(true)
    await expect(importConfig()).rejects.toThrow(
      /EXPO_PUBLIC_OXIDE_ENV=dev requires EXPO_PUBLIC_OXIDE_PORTAL/,
    )
  })

  it("THROWS: dev selector without a manifest URL", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    setDev(true)
    await expect(importConfig()).rejects.toThrow(
      /EXPO_PUBLIC_OXIDE_ENV=dev requires EXPO_PUBLIC_OXIDE_MANIFEST_URL/,
    )
  })

  it("THROWS: an invalid EXPO_PUBLIC_OXIDE_ENV (typo) fails fast, never silently staging", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "deev" // typo for "dev"
    setDev(true)
    await expect(importConfig()).rejects.toThrow(/not a valid oxide env selector/)
  })

  it("local selector + portal resolves the local sandbox manifest", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "local"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE).toEqual({
      manifestUrl: "http://localhost:8083/oxide/sandbox.json",
      portal: PORTAL,
      expectedGitSha: undefined,
    })
  })

  it("local selector without a portal leaves the pointer to the profile", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "local"
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE).toBeUndefined()
  })

  it("sandbox selector rewrites the local manifest URL for physical devices", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    process.env.EXPO_PUBLIC_DEV_MACHINE_IP = "192.168.1.50"
    vi.doMock("expo-device", () => ({
      isDevice: true,
    }))
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE?.manifestUrl).toBe(
      "http://192.168.1.50:8083/oxide/sandbox.json",
    )
  })

  it("THROWS: release + local selector, no escape hatch — sandbox manifest cannot ship", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "local"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    setProfilePair()
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/sandbox manifest must never ship/)
  })

  it("THROWS: release + dev selector, no escape hatch — guard sees the selected dev.v4.json", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "https://d1162cdsa8f9md.cloudfront.net/dev.v4.json"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    setProfilePair()
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/must never ship in a released binary/)
  })

  it("THROWS: a query suffix on the dev manifest URL does not slip past the guard", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL =
      "https://d1162cdsa8f9md.cloudfront.net/dev.v4.json?cache=1"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    setProfilePair()
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/must never ship in a released binary/)
  })

  it("THROWS: escape hatch set to anything but 'true' still crashes on dev.json", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE = "1"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "https://d1162cdsa8f9md.cloudfront.net/dev.json"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    setProfilePair()
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/must never ship in a released binary/)
  })

  it("does NOT throw: release + dev selector + local-smoke escape hatch", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "https://d1162cdsa8f9md.cloudfront.net/dev.json"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL = PORTAL
    process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE = "true"
    setProfilePair()
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  const MAINNET_SHA = "3e22bc848458039c94b406de93075581e00177e5"

  it("does NOT throw: release mainnet build with all pointers filled → resolves mainnet values", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_NODE_URL_MAINNET = "https://mainnet-node.example"
    process.env.EXPO_PUBLIC_L1_RPC_URL_MAINNET = "https://mainnet-l1.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/prod.v4.json"
    process.env.EXPO_PUBLIC_OXIDE_PORTAL_MAINNET = PORTAL
    process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET = MAINNET_SHA
    setProfilePair()
    setDev(false)
    const config = await importConfig()
    expect(config.NETWORK).toBe("mainnet")
    expect(config.NODE_URL).toBe("https://mainnet-node.example")
    expect(config.L1_RPC_URL).toBe("https://mainnet-l1.example")
    expect(config.OXIDE_ENV_OVERRIDE?.manifestUrl).toBe("https://oxide.example/prod.v4.json")
    expect(config.OXIDE_ENV_OVERRIDE?.portal).toBe(PORTAL)
    expect(config.OXIDE_ENV_OVERRIDE?.expectedGitSha).toBe(MAINNET_SHA)
  })

  it("THROWS: mainnet build with no oxide manifest pointer (fail-closed)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_NODE_URL_MAINNET = "https://mainnet-node.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    // fires at the pointer resolver regardless of release mode
    setDev(true)
    await expect(importConfig()).rejects.toThrow(/requires EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET/)
  })

  it("THROWS: mainnet build with a manifest pointer but no same-sha gitSha", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_NODE_URL_MAINNET = "https://mainnet-node.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/prod.v4.json"
    // EXPECTED_GIT_SHA_MAINNET intentionally unset → the manifest gate would
    // otherwise degrade to schema-only. Fires at the pointer resolver in dev too.
    setDev(true)
    await expect(importConfig()).rejects.toThrow(
      /requires EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET/,
    )
  })

  it("THROWS: mainnet build with a manifest pointer and sha but no portal pin", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_NODE_URL_MAINNET = "https://mainnet-node.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/prod.v4.json"
    process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET = MAINNET_SHA
    setDev(true)
    await expect(importConfig()).rejects.toThrow(/requires EXPO_PUBLIC_OXIDE_PORTAL_MAINNET/)
  })

  it("THROWS: release mainnet build with an empty ACCOUNT_SERVICE_URL pointer", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_NODE_URL_MAINNET = "https://mainnet-node.example"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/prod.v4.json"
    // portal + gitSha set so the pointer resolver passes and the empty ACCOUNT_SERVICE_URL is what trips.
    process.env.EXPO_PUBLIC_OXIDE_PORTAL_MAINNET = PORTAL
    process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET = MAINNET_SHA
    setProfilePair()
    setDev(false)
    await expect(importConfig()).rejects.toThrow(
      /Mainnet release build is missing required pointer/,
    )
  })
})
