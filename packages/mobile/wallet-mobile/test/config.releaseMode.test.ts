/**
 * Tests for the release-mode runtime assertion that refuses to load
 * `config.ts` when `EXPO_PUBLIC_IS_TEST_ACCOUNT=true` AND `__DEV__=false`.
 *
 * Re-imports `config.ts` per case via `vi.resetModules()`; mocks
 * `expo-device` so the unrelated `IS_SIMULATOR` constant doesn't blow
 * up. Each case sets `globalThis.__DEV__` and the env var before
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

// Stub the SDK exports config.ts pulls — unrelated to the assertion under
// test but must resolve for the import to succeed. `readTimingBenchFlag`
// returns false so the timing-bench guard never fires in these cases.
vi.mock("@obsidion/sdk", () => ({
  AZTEC_NODE_URL: "http://localhost:8080",
  L1_RPC_URL: { LOCAL: "http://localhost:8545" },
  Network: { SANDBOX: "sandbox", TESTNET: "testnet" },
  TESTNET_NODE_URL: "http://testnet:8080",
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
  })

  afterEach(() => {
    if (ORIGINAL_ENV === undefined) {
      delete process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT
    } else {
      process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = ORIGINAL_ENV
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
})
