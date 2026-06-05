/**
 * U7 — ambient BenchmarkRecorder.
 *
 * Subscribes to the real sdk benchmarkRegistry singleton and persists a growing
 * report after each finalized tx (across flows). Pins: accumulation + per-tx
 * persist, the per-tx onSample hook, sink release on stop(), and that a persist
 * failure never throws out of the recorder (must not disrupt a real send).
 */
import { describe, it, expect, beforeEach, vi } from "vitest"
import type {
  BenchmarkFlow,
  BenchmarkProvenance,
  BenchmarkReport,
  BenchmarkSample,
} from "@obsidion/core/types"
import { benchmarkRegistry } from "@obsidion/sdk"
import { BenchmarkRecorder } from "../../src/core/services/benchmark/BenchmarkRecorder"

const PROVENANCE: BenchmarkProvenance = {
  buildMode: "debug",
  aztecVersion: "4.3.0",
  oxideEnabled: true,
  accountMode: "passkey",
  timestampMs: 1,
}

/** Simulate a real tx finalizing: both legs report for one operationId. */
function finalizeTx(operationId: string, flow: BenchmarkFlow, proving = 200): void {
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
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe("BenchmarkRecorder", () => {
  beforeEach(() => {
    benchmarkRegistry.setSampleSink(undefined)
  })

  it("persists each finalized tx (sample + rolling report), across flows", async () => {
    const samples: { flow: string; cold: boolean }[] = []
    const reports: BenchmarkReport[] = []
    const recorder = new BenchmarkRecorder({
      provenance: PROVENANCE,
      persist: (sample, report) => {
        samples.push({ flow: sample.flow, cold: sample.cold })
        reports.push(report)
      },
    })
    recorder.start()
    finalizeTx("op1", "send")
    finalizeTx("op2", "withdraw")
    finalizeTx("op3", "paylink-create")
    await flush()

    expect(samples).toHaveLength(3) // one persist per tx, with the per-tx sample
    expect(samples.map((s) => s.flow)).toEqual(["send", "withdraw", "paylink-create"])
    expect(reports[2]!.samples).toHaveLength(3) // rolling report accumulates
    recorder.stop()
  })

  it("passes the accumulator-assigned cold flag on the persisted sample", async () => {
    const cold: boolean[] = []
    const recorder = new BenchmarkRecorder({
      provenance: PROVENANCE,
      persist: (sample) => {
        cold.push(sample.cold)
      },
    })
    recorder.start()
    finalizeTx("op1", "send") // first send → cold
    finalizeTx("op2", "send") // second send → not cold
    await flush()
    expect(cold).toEqual([true, false])
    recorder.stop()
  })

  it("stop() releases the sink — no further persists", async () => {
    const samples: BenchmarkSample[] = []
    const recorder = new BenchmarkRecorder({
      provenance: PROVENANCE,
      persist: (sample) => {
        samples.push(sample)
      },
    })
    recorder.start()
    finalizeTx("op1", "send")
    await flush()
    recorder.stop()
    finalizeTx("op2", "send") // after stop → sink released → ignored
    await flush()
    expect(samples).toHaveLength(1)
  })

  it("a persist failure never throws out of the recorder (real send unaffected)", async () => {
    const recorder = new BenchmarkRecorder({
      provenance: PROVENANCE,
      persist: () => {
        throw new Error("disk full")
      },
    })
    recorder.start()
    expect(() => finalizeTx("op1", "send")).not.toThrow()
    await flush()
    recorder.stop()
  })
})
