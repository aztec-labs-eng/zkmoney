import { afterEach, describe, expect, it } from "vitest"
import { benchmarkRegistry, readTimingBenchFlag, setTimingBenchFlag } from "@obsidion/sdk"
import type { BenchmarkSample } from "@obsidion/core/types"
import { txTimingProps, wireTxTimingAnalytics } from "../src/lib/txTimingAnalytics"

afterEach(() => {
  setTimingBenchFlag(undefined)
  benchmarkRegistry.setSampleSink(undefined)
})

describe("txTimingProps", () => {
  it("flattens a sample to rounded per-phase durations", () => {
    const sample: BenchmarkSample = {
      flow: "paylink-create",
      phases: {
        sync: 100.4,
        simulation: 2000.6,
        enclave: 300.5,
        userWitgen: 4000.2,
        kernelWitgen: 5000.9,
        proving: 12000.1,
      },
      total: 23402.7,
      unaccounted: 12.3,
      cold: false,
      status: "ok",
      notesUsed: 3,
    }
    expect(txTimingProps(sample)).toEqual({
      flow: "paylink-create",
      status: "ok",
      notes_used: 3,
      sync_ms: 100,
      simulation_ms: 2001,
      enclave_ms: 301,
      user_witgen_ms: 4000,
      kernel_witgen_ms: 5001,
      proving_ms: 12000,
      total_ms: 23403,
    })
  })
})

describe("wireTxTimingAnalytics", () => {
  it("turns on benchmark capture", () => {
    expect(readTimingBenchFlag()).toBe(false)
    wireTxTimingAnalytics()
    expect(readTimingBenchFlag()).toBe(true)
  })
})
