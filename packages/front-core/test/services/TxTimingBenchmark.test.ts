/**
 * U1 — TxTimingBenchmark accumulator + serializer.
 *
 * Covers: drop-cold (first ok sample per flow excluded), p50/p90 interpolation
 * on known arrays, thermal stratification (serious/critical excluded +
 * thermalWarning), the n=0 / no-divide-by-zero edge, and the privacy gate
 * (serialized JSON carries only declared schema keys).
 */
import { describe, it, expect } from "vitest"
import type {
  BenchmarkFlow,
  BenchmarkProvenance,
  BenchmarkSample,
  PhaseDurations,
  ThermalState,
} from "@obsidion/core/types"
import {
  TxTimingBenchmark,
  serializeBenchmarkReport,
} from "../../src/core/services/benchmark/TxTimingBenchmark.js"

const ZERO_PHASES: PhaseDurations = {
  simTee: 0,
  simPreProve: 0,
  simulation: 0,
  enclave: 0,
  sync: 0,
  userWitgen: 0,
  kernelWitgen: 0,
  proving: 0,
}

function sample(
  flow: BenchmarkFlow,
  opts: {
    proving?: number
    status?: BenchmarkSample["status"]
    thermalState?: ThermalState
    phases?: Partial<PhaseDurations>
  } = {},
): BenchmarkSample {
  const phases: PhaseDurations = { ...ZERO_PHASES, ...opts.phases }
  if (opts.proving !== undefined) phases.proving = opts.proving
  const s: BenchmarkSample = {
    flow,
    phases,
    total: phases.proving,
    unaccounted: 0,
    cold: false,
    status: opts.status ?? "ok",
  }
  if (opts.thermalState) s.thermalState = opts.thermalState
  return s
}

const PROVENANCE: BenchmarkProvenance = {
  deviceModel: "iPhone17,1",
  soc: "A19 Pro",
  iosVersion: "26.4",
  buildMode: "release",
  aztecVersion: "4.3.0",
  oxideEnabled: true,
  accountMode: "passkey",
  commitSha: "fdc3e2078",
  timestampMs: 1_780_000_000_000,
}

describe("TxTimingBenchmark", () => {
  it("drops the cold (first ok) sample per flow and computes p50/p90 over the rest", () => {
    const b = new TxTimingBenchmark()
    // First ok sample is cold (proving=100 must NOT influence stats).
    b.add(sample("send", { proving: 100 }))
    for (const v of [10, 20, 30, 40]) b.add(sample("send", { proving: v }))

    const [send] = b.summary()
    expect(send!.flow).toBe("send")
    expect(send!.n).toBe(4)
    // sorted non-cold = [10,20,30,40]; p50 rank=1.5 → 25; p90 rank=2.7 → 37
    expect(send!.phases.proving.p50).toBe(25)
    expect(send!.phases.proving.p90).toBeCloseTo(37, 6)
    expect(send!.phases.proving.min).toBe(10)
    expect(send!.phases.proving.max).toBe(40) // cold's 100 excluded
    expect(send!.thermalWarning).toBe(false)
  })

  it("interpolates p90 on a known 5-element array", () => {
    const b = new TxTimingBenchmark()
    b.add(sample("send", { proving: 999 })) // cold, excluded
    for (const v of [10, 20, 30, 40, 50]) b.add(sample("send", { proving: v }))

    const [send] = b.summary()
    expect(send!.n).toBe(5)
    // sorted = [10,20,30,40,50]; p50 rank=2 → 30; p90 rank=3.6 → 40+0.6*10 = 46
    expect(send!.phases.proving.p50).toBe(30)
    expect(send!.phases.proving.p90).toBeCloseTo(46, 6)
  })

  it("emits an n=0 summary (no divide-by-zero) when a flow has only a cold sample", () => {
    const b = new TxTimingBenchmark()
    b.add(sample("withdraw", { proving: 42 })) // only sample → cold → excluded

    const summaries = b.summary()
    expect(summaries).toHaveLength(1)
    expect(summaries[0]!.flow).toBe("withdraw")
    expect(summaries[0]!.n).toBe(0)
    expect(summaries[0]!.phases.proving.p50).toBe(0)
    expect(summaries[0]!.phases.proving.p90).toBe(0)
  })

  it("excludes serious/critical thermal samples and sets thermalWarning", () => {
    const b = new TxTimingBenchmark()
    b.add(sample("send", { proving: 5 })) // cold
    b.add(sample("send", { proving: 10, thermalState: "nominal" }))
    b.add(sample("send", { proving: 20, thermalState: "fair" }))
    b.add(sample("send", { proving: 30, thermalState: "nominal" }))
    b.add(sample("send", { proving: 999, thermalState: "serious" })) // excluded
    b.add(sample("send", { proving: 999, thermalState: "critical" })) // excluded

    const [send] = b.summary()
    expect(send!.n).toBe(3) // 10, 20, 30
    expect(send!.thermalWarning).toBe(true)
    expect(send!.phases.proving.max).toBe(30) // throttled 999s excluded
  })

  it("ignores non-ok samples in stats but still counts the flow as seen", () => {
    const b = new TxTimingBenchmark()
    b.add(sample("paylink-create", { proving: 50, status: "failed" }))
    b.add(sample("paylink-create", { proving: 60, status: "incomplete" }))

    const [s] = b.summary()
    expect(s!.flow).toBe("paylink-create")
    expect(s!.n).toBe(0) // no ok samples → no cold either → nothing eligible
  })

  it("privacy gate: serialized JSON carries only declared schema keys", () => {
    const b = new TxTimingBenchmark()
    // Inject stray tx-identifying keys that must NOT survive serialization.
    const polluted = {
      ...sample("send", { proving: 10 }),
      txHash: "0xdeadbeef",
      recipient: "0xvictim",
      oracles: ["getNotes"],
    } as unknown as BenchmarkSample
    b.add(sample("send", { proving: 5 })) // cold
    b.add(polluted)

    const pollutedProvenance = {
      ...PROVENANCE,
      rpcUrl: "https://secret.node",
    } as unknown as BenchmarkProvenance

    const { json } = serializeBenchmarkReport(b.report(pollutedProvenance))
    const parsed = JSON.parse(json)

    const allowedSampleKeys = new Set([
      "flow",
      "phases",
      "total",
      "unaccounted",
      "thermalState",
      "cold",
      "status",
      "note",
    ])
    for (const s of parsed.samples) {
      for (const k of Object.keys(s)) expect(allowedSampleKeys.has(k)).toBe(true)
    }
    const allowedProvenanceKeys = new Set([
      "deviceModel",
      "soc",
      "iosVersion",
      "buildMode",
      "aztecVersion",
      "oxideEnabled",
      "accountMode",
      "commitSha",
      "timestampMs",
    ])
    for (const k of Object.keys(parsed.provenance)) expect(allowedProvenanceKeys.has(k)).toBe(true)

    // Spot-check the specific leaked keys are gone.
    expect(JSON.stringify(parsed)).not.toContain("0xdeadbeef")
    expect(JSON.stringify(parsed)).not.toContain("secret.node")
    expect(JSON.stringify(parsed)).not.toContain("oracles")
  })

  it("serializes a readable md report with a per-flow phase table", () => {
    const b = new TxTimingBenchmark()
    b.add(sample("send", { proving: 5 }))
    b.add(sample("send", { proving: 10 }))

    const { md } = serializeBenchmarkReport(b.report(PROVENANCE))
    expect(md).toContain("# Tx Timing Benchmark")
    expect(md).toContain("## send (n=1)")
    expect(md).toContain("| proving |")
    expect(md).toContain("iPhone17,1")
  })

  it("privacy gate: serializeBenchmarkReport sanitizes a RAW report passed directly", () => {
    // Bypass the accumulator's report() — feed a polluted report straight to
    // the public serializer. It must still strip stray keys (defense-in-depth:
    // the serializer is itself the gate, not just report()).
    const zeroStat = { p50: 0, p90: 0, min: 0, max: 0, n: 0 }
    const fullPhases = {
      simTee: zeroStat,
      simPreProve: zeroStat,
      simulation: zeroStat,
      enclave: zeroStat,
      sync: zeroStat,
      userWitgen: zeroStat,
      kernelWitgen: zeroStat,
      proving: zeroStat,
    }
    const rawReport = {
      provenance: { ...PROVENANCE, rpcUrl: "https://secret.node" },
      summaries: [
        { flow: "send", n: 1, phases: fullPhases, thermalWarning: false, txHash: "0xsummaryleak" },
      ],
      samples: [
        {
          ...sample("send", { proving: 10 }),
          txHash: "0xdeadbeef",
          recipient: "0xvictim",
        },
      ],
    } as unknown as Parameters<typeof serializeBenchmarkReport>[0]

    const { json } = serializeBenchmarkReport(rawReport)
    expect(json).not.toContain("0xdeadbeef")
    expect(json).not.toContain("secret.node")
    expect(json).not.toContain("recipient")
    expect(json).not.toContain("0xsummaryleak") // polluted summary key stripped too
    const parsed = JSON.parse(json)
    expect("rpcUrl" in parsed.provenance).toBe(false)
    expect(parsed.samples.every((s: Record<string, unknown>) => !("txHash" in s))).toBe(true)
    expect(parsed.summaries.every((s: Record<string, unknown>) => !("txHash" in s))).toBe(true)
  })
})
