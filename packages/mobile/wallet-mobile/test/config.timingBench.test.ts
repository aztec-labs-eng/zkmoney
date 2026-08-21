/**
 * U6 — the timing-benchmark release WARNING in `config.ts`.
 *
 * The guard `console.warn`s (it does NOT throw — the flag is benign, scalar-only)
 * when `EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH=true` AND `__DEV__=false` AND the
 * build is NOT marked a benchmark build (`expoConfig.extra.BENCHMARK_BUILD` or
 * `EXPO_PUBLIC_OBSIDION_BENCHMARK_BUILD`). Re-imports `config.ts` per case via
 * `vi.resetModules()`; `IS_TEST_ACCOUNT` is forced false so the unrelated
 * test-account guard stays inert.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Mutable build flag the expo-constants mock reads live (so each re-import sees
// the current case's value).
const hoisted = vi.hoisted(() => ({ benchmarkBuild: "false" }))

vi.mock("expo-device", () => ({ isDevice: false }))
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        get BENCHMARK_BUILD() {
          return hoisted.benchmarkBuild
        },
      },
    },
  },
}))
// `readTimingBenchFlag` mirrors the real env-var reader so cases can toggle it
// via the env var, matching production behavior. The oxide-manifest exports
// (SERVICE_PORTS / resolveOxideEnvProfile) and the https TESTNET URL must
// resolve for config.ts's release guards to reach the timing-bench warning
// without first tripping the dev.json / HTTPS guards.
vi.mock("@obsidion/sdk", () => ({
  AZTEC_NODE_URL: "http://localhost:8080",
  L1_RPC_URL: { LOCAL: "http://localhost:8545" },
  Network: { SANDBOX: "sandbox", TESTNET: "testnet" },
  SERVICE_PORTS: { configService: 8083 },
  TESTNET_NODE_URL: "https://testnet.example",
  resolveOxideEnvProfile: () => null,
  readTimingBenchFlag: () => process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH === "true",
}))

const ORIGINAL_TEST_ACCT = process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT
const ORIGINAL_BENCH = process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH

function setDev(value: boolean): void {
  ;(globalThis as Record<string, unknown>).__DEV__ = value
}

function importConfig(): Promise<typeof import("../src/config")> {
  return import("../src/config")
}

describe("config.ts timing-benchmark release alarm", () => {
  let alarmSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetModules()
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false" // keep the test-account guard inert
    // Keep the release profile-URL guard inert — the alarm under test is what should fire.
    process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL = "https://profiles.example/profiles/staging.json"
    process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID = "staging"
    hoisted.benchmarkBuild = "false"
    alarmSpy = vi.spyOn(console, "error").mockImplementation(() => {})
  })

  afterEach(() => {
    if (ORIGINAL_TEST_ACCT === undefined) delete process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT
    else process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = ORIGINAL_TEST_ACCT
    if (ORIGINAL_BENCH === undefined) delete process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH
    else process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = ORIGINAL_BENCH
    delete process.env.EXPO_PUBLIC_OBSIDION_BENCHMARK_BUILD
    delete process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL
    delete process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID
    delete (globalThis as Record<string, unknown>).__DEV__
    vi.restoreAllMocks()
  })

  // The guard never throws — it must not block a (legitimate) local Release
  // benchmark. It only raises an error-level alarm when the flag is active in an unmarked Release.

  it("no alarm: flag on, __DEV__=true (dev benchmark)", async () => {
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = "true"
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
    expect(alarmSpy).not.toHaveBeenCalled()
  })

  it("no alarm: flag off, __DEV__=false (normal release)", async () => {
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = "false"
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
    expect(alarmSpy).not.toHaveBeenCalled()
  })

  it("no alarm: flag on, release, BENCHMARK_BUILD=true (dedicated benchmark build)", async () => {
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = "true"
    hoisted.benchmarkBuild = "true"
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
    expect(alarmSpy).not.toHaveBeenCalled()
  })

  it("no alarm: flag on, release, EXPO_PUBLIC_OBSIDION_BENCHMARK_BUILD=true (local Release benchmark)", async () => {
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = "true"
    process.env.EXPO_PUBLIC_OBSIDION_BENCHMARK_BUILD = "true" // env opt-in, no EAS profile
    hoisted.benchmarkBuild = "false"
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
    expect(alarmSpy).not.toHaveBeenCalled()
  })

  it("ALARMS (does not throw): flag on, release, no benchmark marker", async () => {
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = "true"
    hoisted.benchmarkBuild = "false"
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined() // never throws → app still boots
    expect(alarmSpy).toHaveBeenCalledTimes(1)
    expect(String(alarmSpy.mock.calls[0]![0])).toMatch(
      /TxTimingBenchmark.*active in a Release build/,
    )
  })
})
