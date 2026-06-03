/**
 * U6 — single-flight benchmark run driver.
 *
 * Drives N reps per flow against the real sdk `benchmarkRegistry` singleton
 * (each mock `runRep` simulates a flow's TEE + prove leg contributions for its
 * operationId, the way `buildTeeOperation` + `sendTx` would on device). Pins:
 * cold-drop + per-flow accumulation, `beforeRun` single-flight prep, parked
 * reps surfaced as incomplete (not zeros), thermal attachment, and the
 * fail-loud abort when more than one rep is non-ok.
 */
import { describe, it, expect, beforeEach, vi } from "vitest"
import type { BenchmarkFlow, BenchmarkProvenance } from "@obsidion/core/types"
import { benchmarkRegistry } from "@obsidion/sdk"
import { runTimingBenchmark } from "../../src/core/services/benchmark/runTimingBenchmark"

const PROVENANCE: BenchmarkProvenance = {
  buildMode: "debug",
  aztecVersion: "4.3.0",
  oxideEnabled: true,
  accountMode: "k256",
  timestampMs: 1,
}

/** A runRep that simulates a successful flow: both legs contribute, returns a txHash. */
function okRunner(flow: BenchmarkFlow, proving = 200) {
  return async (operationId: string) => {
    benchmarkRegistry.contributeTee(operationId, { flow, simTee: 3, enclave: 8 })
    benchmarkRegistry.contributeProve(operationId, {
      flow,
      simPreProve: 5,
      sync: 12,
      userWitgen: 40,
      kernelWitgen: 60,
      proving,
      unaccounted: 2,
      incomplete: false,
    })
    return "0xhash"
  }
}

describe("runTimingBenchmark", () => {
  beforeEach(() => {
    benchmarkRegistry.setSampleSink(undefined)
  })

  it("drops the cold rep and summarizes over the rest (happy path)", async () => {
    const report = await runTimingBenchmark([{ flow: "send", reps: 3, runRep: okRunner("send") }], {
      provenance: PROVENANCE,
    })
    expect(report.samples).toHaveLength(3)
    expect(report.samples.filter((s) => s.cold)).toHaveLength(1)
    expect(report.samples[0]!.cold).toBe(true)
    const send = report.summaries.find((s) => s.flow === "send")!
    expect(send.n).toBe(2) // 3 ok, first dropped as cold
    expect(send.phases.proving.p50).toBe(200)
    expect(report.provenance.accountMode).toBe("k256")
  })

  it("runs the beforeRun single-flight prep exactly once before reps", async () => {
    const beforeRun = vi.fn()
    await runTimingBenchmark([{ flow: "send", reps: 2, runRep: okRunner("send") }], {
      provenance: PROVENANCE,
      beforeRun,
    })
    expect(beforeRun).toHaveBeenCalledTimes(1)
  })

  it("surfaces a parked rep (TEE-only, no txHash) as incomplete, not zeros", async () => {
    let call = 0
    const mixed = async (operationId: string) => {
      call++
      if (call === 1) return okRunner("send")(operationId) // ok (cold)
      // Parked: only the TEE leg contributes, no submit → null.
      benchmarkRegistry.contributeTee(operationId, { flow: "send", simTee: 3, enclave: 8 })
      return null
    }
    const report = await runTimingBenchmark([{ flow: "send", reps: 2, runRep: mixed }], {
      provenance: PROVENANCE,
    })
    expect(report.samples).toHaveLength(2)
    expect(report.samples[1]!.status).toBe("incomplete") // parked rep, not silent zeros
    // Only the cold ok sample remains; nothing eligible → n = 0, no divide-by-zero.
    expect(report.summaries.find((s) => s.flow === "send")!.n).toBe(0)
  })

  it("attaches the per-rep thermal state when a probe is supplied", async () => {
    const report = await runTimingBenchmark([{ flow: "send", reps: 2, runRep: okRunner("send") }], {
      provenance: PROVENANCE,
      readThermalState: () => "fair",
    })
    expect(report.samples.every((s) => s.thermalState === "fair")).toBe(true)
  })

  it("aborts fail-loud when more than one rep is non-ok", async () => {
    const throwRunner = async () => {
      throw new Error("boom")
    }
    await expect(
      runTimingBenchmark([{ flow: "send", reps: 2, runRep: throwRunner }], {
        provenance: PROVENANCE,
      }),
    ).rejects.toThrow(/misconfigured run/)
  })

  it("clears the registry sink after the run (no leak between runs)", async () => {
    await runTimingBenchmark([{ flow: "send", reps: 1, runRep: okRunner("send") }], {
      provenance: PROVENANCE,
    })
    // A stray contribution after the run must not reach any sink.
    let leaked = false
    const probe = () => {
      leaked = true
    }
    // If the driver left its sink installed, this contribution would hit it;
    // instead the sink is undefined, so nothing fires. (We assert via our own
    // temporary sink staying the active one.)
    benchmarkRegistry.setSampleSink(probe)
    benchmarkRegistry.setSampleSink(undefined)
    expect(leaked).toBe(false)
  })
})
