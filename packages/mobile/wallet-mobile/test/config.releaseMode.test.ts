/**
 * Tests for the release-mode runtime assertions in `config.ts`:
 *   1. refuses to load when `EXPO_PUBLIC_IS_TEST_ACCOUNT=true` AND `__DEV__=false`
 *   2. refuses to load a release build whose resolved oxide manifest URL is
 *      dev.json (the repurposable dev manifest must never ship)
 *   3. refuses to load a release build with non-HTTPS non-enclave outbound
 *      URLs (ATS arbitrary-loads is on, so TLS must be enforced app-side)
 *   4. refuses account-service test mode outside private/local endpoints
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
  ADDRESS_REGISTRY_URL: "https://registry.example/addresses",
  AZTEC_NODE_URL: "http://localhost:8080",
  L1_RPC_URL: { LOCAL: "http://localhost:8545", MAINNET: "https://eth-mainnet.example" },
  Network: { SANDBOX: "sandbox", TESTNET: "testnet", MAINNET: "mainnet" },
  SERVICE_PORTS: { addressRegistry: 8082 },
  TESTNET_NODE_URL: "https://testnet.example",
  // Honor the `override` arg: config.ts always passes its (now-required)
  // OXIDE_ENV_OVERRIDE profile, so the guards see exactly what the runtime sees.
  resolveOxideEnvProfile: (_net: unknown, override: unknown) => override,
  readTimingBenchFlag: () => false,
}))

const ORIGINAL_ENV = process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT
const ORIGINAL_NETWORK = process.env.EXPO_PUBLIC_NETWORK

function setDev(value: boolean): void {
  ;(globalThis as Record<string, unknown>).__DEV__ = value
}

async function importConfig(): Promise<typeof import("../src/config")> {
  return import("../src/config")
}

// Simulate the time bomb the dev.json guard defends against: the SHIPPED
// per-network OXIDE_ENV_PROFILES constant resolving dev.json. With the profile
// now required (never undefined), this is the only non-selector path by which
// dev.json can reach a release build.
async function mockShippedTestnetProfile(manifestUrl: string): Promise<void> {
  const actual = await vi.importActual<typeof import("@obsidion/core/constants")>(
    "@obsidion/core/constants",
  )
  vi.doMock("@obsidion/core/constants", () => ({
    ...actual,
    OXIDE_ENV_PROFILES: {
      ...actual.OXIDE_ENV_PROFILES,
      testnet: { manifestUrl, version: "v4" },
    },
  }))
}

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
    delete process.env.EXPO_PUBLIC_OXIDE_ENV
    delete process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL
    delete process.env.EXPO_PUBLIC_OXIDE_VERSION
    delete process.env.EXPO_PUBLIC_DEV_MACHINE_IP
    delete process.env.EXPO_PUBLIC_NODE_URL_MAINNET
    delete process.env.EXPO_PUBLIC_L1_RPC_URL_MAINNET
    delete process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET
    delete process.env.EXPO_PUBLIC_OXIDE_VERSION_MAINNET
    delete process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET
    if (ORIGINAL_NETWORK === undefined) {
      delete process.env.EXPO_PUBLIC_NETWORK
    } else {
      process.env.EXPO_PUBLIC_NETWORK = ORIGINAL_NETWORK
    }
    delete (globalThis as Record<string, unknown>).__DEV__
    vi.doUnmock("@obsidion/core/constants")
  })

  it("does NOT throw: IS_TEST_ACCOUNT=false, __DEV__=true (dev prod-mode)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("does NOT throw: IS_TEST_ACCOUNT=false, __DEV__=false (release prod-mode)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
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
    setDev(false)
    await expect(importConfig()).rejects.toThrow(
      /EXPO_PUBLIC_IS_TEST_ACCOUNT=true must not ship in a release build/,
    )
  })

  it("THROWS: release build whose SHIPPED per-network profile is dev.json", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    await mockShippedTestnetProfile("https://d1162cdsa8f9md.cloudfront.net/dev.json")
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/dev\.json must never ship/)
  })

  it("does NOT throw: release build at dev.json WITH the local-smoke escape hatch", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE = "true"
    await mockShippedTestnetProfile("https://d1162cdsa8f9md.cloudfront.net/dev.json")
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("THROWS: escape hatch set to anything but 'true' still crashes on dev.json", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE = "1"
    await mockShippedTestnetProfile("https://d1162cdsa8f9md.cloudfront.net/dev.json")
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/dev\.json must never ship/)
  })

  it("does NOT throw: dev build pointed at dev.json (the validation posture)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    await mockShippedTestnetProfile("https://d1162cdsa8f9md.cloudfront.net/dev.json")
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("does NOT throw: release build resolves the shipped staging manifest (the default)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    setDev(false)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE.manifestUrl).toContain("staging.json")
  })

  it("THROWS: release build with a non-HTTPS non-enclave outbound URL", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "http://account.example"
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/non-HTTPS outbound endpoints/)
  })

  it("does NOT throw: dev build with a non-HTTPS outbound URL (local dev)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "http://localhost:5050"
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("THROWS: release build with account-service test mode on a public URL", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE = "true"
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/ACCOUNT_SERVICE_TEST_MODE/)
  })

  it("does NOT throw: release local-smoke build with account-service test mode on localhost", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "http://localhost:5060"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE = "true"
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  // ─── EXPO_PUBLIC_OXIDE_ENV selector ───────────────────────────────────────
  // OXIDE_ENV_OVERRIDE is the single value both the guards (via the
  // resolveOxideEnvProfile override arg) and app/_layout.tsx
  // (contractServiceOptions.oxideEnvProfile) consume — asserting it here plus the
  // guard cases below pins guard/runtime parity. OXIDE_DEV_ENV_PROFILE comes from
  // the UNMOCKED @obsidion/core/constants, so these assert the real dev profile.

  it("dev selector resolves the dev profile (dev.json + full expectedGitSha)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    setDev(true) // dev build: the dev.json guard is inert, so the export is inspectable
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE?.manifestUrl).toBe(
      "https://d1162cdsa8f9md.cloudfront.net/dev.json",
    )
    expect(config.OXIDE_ENV_OVERRIDE?.version).toBe("v4")
    const { OXIDE_DEV_ENV_PROFILE } = await vi.importActual<
      typeof import("@obsidion/core/constants")
    >("@obsidion/core/constants")
    expect(config.OXIDE_ENV_OVERRIDE?.expectedGitSha).toBe(OXIDE_DEV_ENV_PROFILE.expectedGitSha)
  })

  it("staging (unset) → the shipped per-network profile is materialized (no undefined)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    setDev(true)
    const config = await importConfig()
    const { OXIDE_ENV_PROFILES, GENERATIONS } = await vi.importActual<
      typeof import("@obsidion/core/constants")
    >("@obsidion/core/constants")
    expect(config.OXIDE_ENV_OVERRIDE.manifestUrl).toBe(
      OXIDE_ENV_PROFILES["testnet" as keyof typeof OXIDE_ENV_PROFILES]?.manifestUrl,
    )
    expect(config.OXIDE_ENV_OVERRIDE.manifestUrl).toContain("staging.json")
    // Band + drift-WARN sha derive from the canonical GENERATIONS entry (same rule boot uses),
    // so the manifest tuple always matches the booted rollup across cutover.
    const canonical = GENERATIONS.find((g) => g.status === "canonical")!
    expect(config.OXIDE_ENV_OVERRIDE.version).toBe(canonical.stack)
    expect(config.OXIDE_ENV_OVERRIDE.expectedGitSha).toBe(canonical.expectedGitSha)
  })

  it("staging (explicit) → the same shipped per-network profile", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "staging"
    setDev(true)
    const config = await importConfig()
    const { OXIDE_ENV_PROFILES } = await vi.importActual<typeof import("@obsidion/core/constants")>(
      "@obsidion/core/constants",
    )
    expect(config.OXIDE_ENV_OVERRIDE.manifestUrl).toBe(
      OXIDE_ENV_PROFILES["testnet" as keyof typeof OXIDE_ENV_PROFILES]?.manifestUrl,
    )
  })

  it("dev + EXPO_PUBLIC_OXIDE_VERSION=v4 (allowlisted) is accepted", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_VERSION = "v4"
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE?.version).toBe("v4")
  })

  it("dev + EXPO_PUBLIC_OXIDE_VERSION=v5 (allowlisted) is accepted", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_VERSION = "v5"
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE?.version).toBe("v5")
  })

  it("THROWS: dev + a personal stream (vtest) fails fast", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_VERSION = "vtest"
    setDev(true)
    await expect(importConfig()).rejects.toThrow(/not a parity-verified oxide stream/)
  })

  it("THROWS: an invalid EXPO_PUBLIC_OXIDE_ENV (typo) fails fast, never silently staging", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "deev" // typo for "dev"
    setDev(true)
    await expect(importConfig()).rejects.toThrow(/not a valid oxide env selector/)
  })

  it("local selector resolves the local sandbox manifest", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "local"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "http://localhost:8082/oxide/sandbox.json"
    setDev(true)
    const config = await importConfig()
    const { GENERATIONS } = await vi.importActual<typeof import("@obsidion/core/constants")>(
      "@obsidion/core/constants",
    )
    // Version defaults to the GENERATIONS canonical stack, not a hardcoded band.
    expect(config.OXIDE_ENV_OVERRIDE).toEqual({
      manifestUrl: "http://localhost:8082/oxide/sandbox.json",
      version: GENERATIONS.find((g) => g.status === "canonical")?.stack,
      expectedGitSha: undefined,
    })
  })

  it("sandbox local + EXPO_PUBLIC_OXIDE_VERSION=v4 still allowed (pre-cutover band)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "local"
    process.env.EXPO_PUBLIC_OXIDE_VERSION = "v4"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "http://localhost:8082/oxide/sandbox.json"
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE.version).toBe("v4")
  })

  it("sandbox selector rewrites the local manifest URL for physical devices", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL = "http://localhost:8082/oxide/sandbox.json"
    process.env.EXPO_PUBLIC_DEV_MACHINE_IP = "192.168.1.50"
    vi.doMock("expo-device", () => ({
      isDevice: true,
    }))
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE.manifestUrl).toBe(
      "http://192.168.1.50:8082/oxide/sandbox.json",
    )
  })

  it("THROWS: release + local selector, no escape hatch — sandbox manifest cannot ship", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "sandbox"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "local"
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/sandbox\.json must not ship/)
  })

  it("THROWS: release + dev selector, no escape hatch — guard sees the selected dev.json", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/dev\.json must never ship/)
  })

  it("does NOT throw: release + dev selector + local-smoke escape hatch", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE = "true"
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  // ─── EXPO_PUBLIC_NETWORK=mainnet (Design B: env-supplied oxide profile) ─────
  // The mainnet profile is not a shipped OXIDE_ENV_PROFILES constant; it is
  // supplied via EXPO_PUBLIC_OXIDE_*_MAINNET and the mainnet pointers are
  // asserted non-empty in release so a misconfigured binary fails at config load.
  const MAINNET_SHA = "3e22bc848458039c94b406de93075581e00177e5"

  it("does NOT throw: release mainnet build with all pointers filled → resolves mainnet values", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_NODE_URL_MAINNET = "https://mainnet-node.example"
    process.env.EXPO_PUBLIC_L1_RPC_URL_MAINNET = "https://mainnet-l1.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/prod.json"
    process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET = MAINNET_SHA
    setDev(false)
    const config = await importConfig()
    expect(config.NETWORK).toBe("mainnet")
    expect(config.NODE_URL).toBe("https://mainnet-node.example")
    expect(config.L1_RPC_URL).toBe("https://mainnet-l1.example")
    expect(config.OXIDE_ENV_OVERRIDE.manifestUrl).toBe("https://oxide.example/prod.json")
    expect(config.OXIDE_ENV_OVERRIDE.version).toBe("v4")
    expect(config.OXIDE_ENV_OVERRIDE.expectedGitSha).toBe(MAINNET_SHA)
  })

  it("THROWS: mainnet build with no oxide manifest pointer (Design B fail-closed)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_NODE_URL_MAINNET = "https://mainnet-node.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    // fires at the profile resolver regardless of release mode
    setDev(true)
    await expect(importConfig()).rejects.toThrow(/requires EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET/)
  })

  it("THROWS: mainnet build with a manifest pointer but no same-sha gitSha", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    process.env.EXPO_PUBLIC_NODE_URL_MAINNET = "https://mainnet-node.example"
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/prod.json"
    // EXPECTED_GIT_SHA_MAINNET intentionally unset → the manifest gate would
    // otherwise degrade to schema-only. Fires at the profile resolver in dev too.
    setDev(true)
    await expect(importConfig()).rejects.toThrow(/requires EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET/)
  })

  it("THROWS: release mainnet build with an empty NODE_URL pointer", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_NETWORK = "mainnet"
    // NODE_URL_MAINNET intentionally unset → NODE_URL === ""
    process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL = "https://account.example"
    process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET = "https://oxide.example/prod.json"
    // gitSha set so the profile resolver passes and the empty NODE_URL is what trips.
    process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET = MAINNET_SHA
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/Mainnet release build is missing required pointer/)
  })
})
