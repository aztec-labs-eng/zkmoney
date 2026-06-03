/**
 * U6 — the timing-benchmark release guard in `config.ts`.
 *
 * The guard throws when `EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH=true` AND
 * `__DEV__=false` AND the build is NOT a benchmark build
 * (`expoConfig.extra.BENCHMARK_BUILD !== "true"`). Re-imports `config.ts` per
 * case via `vi.resetModules()`. `IS_TEST_ACCOUNT` is forced false so the
 * unrelated test-account guard stays inert.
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
// via the env var, matching production behavior.
vi.mock("@obsidion/sdk", () => ({
  AZTEC_NODE_URL: "http://localhost:8080",
  L1_RPC_URL: { LOCAL: "http://localhost:8545" },
  Network: { SANDBOX: "sandbox", TESTNET: "testnet" },
  TESTNET_NODE_URL: "http://testnet:8080",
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

describe("config.ts timing-benchmark release guard", () => {
  beforeEach(() => {
    vi.resetModules()
    process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = "false" // keep the test-account guard inert
    hoisted.benchmarkBuild = "false"
  })

  afterEach(() => {
    if (ORIGINAL_TEST_ACCT === undefined) delete process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT
    else process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT = ORIGINAL_TEST_ACCT
    if (ORIGINAL_BENCH === undefined) delete process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH
    else process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = ORIGINAL_BENCH
    delete (globalThis as Record<string, unknown>).__DEV__
  })

  it("does NOT throw: flag on, __DEV__=true (dev benchmark)", async () => {
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = "true"
    setDev(true)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("does NOT throw: flag off, __DEV__=false (normal release)", async () => {
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = "false"
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("does NOT throw: flag on, release, BENCHMARK_BUILD=true (dedicated benchmark build)", async () => {
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = "true"
    hoisted.benchmarkBuild = "true"
    setDev(false)
    await expect(importConfig()).resolves.toBeDefined()
  })

  it("THROWS: flag on, release, BENCHMARK_BUILD=false (prod with bench flag)", async () => {
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH = "true"
    hoisted.benchmarkBuild = "false"
    setDev(false)
    await expect(importConfig()).rejects.toThrow(/must not ship in a non-benchmark release build/)
  })
})
