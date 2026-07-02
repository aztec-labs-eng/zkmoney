/**
 * Tests for the release-mode runtime assertions in `config.ts`:
 *   1. refuses to load when `EXPO_PUBLIC_IS_TEST_ACCOUNT=true` AND `__DEV__=false`
 *   2. refuses to load a release build whose resolved oxide manifest URL is
 *      dev.json (the repurposable dev manifest must never ship)
 *   3. refuses to load a release build with non-HTTPS non-enclave outbound
 *      URLs (ATS arbitrary-loads is on, so TLS must be enforced app-side)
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

// Per-test control over what the (mocked) resolveOxideEnvProfile returns.
const { oxideProfileHolder } = vi.hoisted(() => ({
  oxideProfileHolder: { current: null as { manifestUrl: string; version: string } | null },
}))

// Stub the SDK exports config.ts pulls — these must resolve for the import
// to succeed. URLs are https so the release-mode HTTPS assertion passes by
// default; individual cases override env vars to exercise the guards.
// `readTimingBenchFlag` returns false so the timing-bench guard stays inert.
vi.mock("@obsidion/sdk", () => ({
  ADDRESS_REGISTRY_URL: "https://registry.example/addresses",
  AZTEC_NODE_URL: "http://localhost:8080",
  L1_RPC_URL: { LOCAL: "http://localhost:8545" },
  Network: { SANDBOX: "sandbox", TESTNET: "testnet" },
  SERVICE_PORTS: { addressRegistry: 8082 },
  TESTNET_NODE_URL: "https://testnet.example",
  // Honor the `override` arg so the EXPO_PUBLIC_OXIDE_ENV selector (which config.ts
  // passes as that arg) reaches the guards exactly as the real resolver would.
  // With no override (staging/unset) it falls back to the per-test holder.
  resolveOxideEnvProfile: (_net: unknown, override: unknown) => override ?? oxideProfileHolder.current,
  readTimingBenchFlag: () => false,
}))

const ORIGINAL_ENV = process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT

function setDev(value: boolean): void {
  ;(globalThis as Record<string, unknown>).__DEV__ = value
}

async function importConfig(): Promise<typeof import("../src/config")> {
  return import("../src/config")
}

describe("config.ts release-mode assertion", () => {
  beforeEach(() => {
    vi.resetModules()
    oxideProfileHolder.current = null
  })

  afterEach(() => {
    if (ORIGINAL_ENV === undefined) {
      delete process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT
    } else {
      process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = ORIGINAL_ENV
    }
    delete process.env.EXPO_PUBLIC_RELAYER_URL
    delete process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE
    delete process.env.EXPO_PUBLIC_OXIDE_ENV
    delete process.env.EXPO_PUBLIC_OXIDE_VERSION
    delete (globalThis as Record<string, unknown>).__DEV__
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

  it("THROWS: release build whose resolved oxide manifest URL is dev.json", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    oxideProfileHolder.current = {
      manifestUrl: "https://d1162cdsa8f9md.cloudfront.net/dev.json",
      version: "v4",
    }
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/dev\.json must never ship/)
  })

  it("does NOT throw: release build at dev.json WITH the local-smoke escape hatch", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE = "true"
    oxideProfileHolder.current = {
      manifestUrl: "https://d1162cdsa8f9md.cloudfront.net/dev.json",
      version: "v4",
    }
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("THROWS: escape hatch set to anything but 'true' still crashes on dev.json", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE = "1"
    oxideProfileHolder.current = {
      manifestUrl: "https://d1162cdsa8f9md.cloudfront.net/dev.json",
      version: "v4",
    }
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/dev\.json must never ship/)
  })

  it("does NOT throw: dev build pointed at dev.json (the validation posture)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    oxideProfileHolder.current = {
      manifestUrl: "https://d1162cdsa8f9md.cloudfront.net/dev.json",
      version: "v4",
    }
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("does NOT throw: release build pointed at a staging manifest", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    oxideProfileHolder.current = {
      manifestUrl: "https://staging.example/staging.json",
      version: "v4",
    }
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("THROWS: release build with a non-HTTPS non-enclave outbound URL", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_RELAYER_URL = "http://relayer.example"
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/non-HTTPS outbound endpoints/)
  })

  it("does NOT throw: dev build with a non-HTTPS outbound URL (local dev)", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_RELAYER_URL = "http://localhost:3457"
    setDev(true)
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
    expect(config.OXIDE_ENV_OVERRIDE?.expectedGitSha).toBe(
      "d860a516a3ca81f0db66e876c5f873822fd76913",
    )
  })

  it("staging (unset) → no override; default resolution preserved", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE).toBeUndefined()
  })

  it("staging (explicit) → no override", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "staging"
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE).toBeUndefined()
  })

  it("dev + EXPO_PUBLIC_OXIDE_VERSION=v4 (allowlisted) is accepted", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_VERSION = "v4"
    setDev(true)
    const config = await importConfig()
    expect(config.OXIDE_ENV_OVERRIDE?.version).toBe("v4")
  })

  it("THROWS: dev + a non-allowlisted version (v5) fails fast at config load", async () => {
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false"
    process.env.EXPO_PUBLIC_OXIDE_ENV = "dev"
    process.env.EXPO_PUBLIC_OXIDE_VERSION = "v5"
    setDev(true)
    await expect(importConfig()).rejects.toThrow(/not a parity-verified oxide stream/)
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
})
