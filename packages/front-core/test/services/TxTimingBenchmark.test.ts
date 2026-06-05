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
  SimFunctionTiming,
  ThermalState,
} from "@obsidion/core/types"
import {
  TxTimingBenchmark,
  serializeBenchmarkReport,
  serializeBenchmarkSample,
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
  it("add() returns the stored sample with its assigned cold flag", () => {
    const b = new TxTimingBenchmark()
    const first = b.add(sample("send", { proving: 10 }))
    const second = b.add(sample("send", { proving: 20 }))
    expect(first.cold).toBe(true) // first ok per flow
    expect(second.cold).toBe(false)
  })

  it("serializeBenchmarkSample renders a single-tx phase table + foldering metadata", () => {
    const b = new TxTimingBenchmark()
    const cold = b.add(sample("paylink-create", { proving: 99 }))
    const { md, json } = serializeBenchmarkSample(cold, PROVENANCE)
    expect(md).toContain("# Tx Timing — paylink-create (cold)")
    expect(md).toContain("| Phase | ms |")
    expect(md).toContain("| proving | 99.0 |")
    expect(md).toContain("| **total** |")
    const parsed = JSON.parse(json)
    expect(parsed.sample.flow).toBe("paylink-create")
    expect(parsed.sample.cold).toBe(true)
    // privacy gate still applies to the single-sample serializer
    expect(Object.keys(parsed)).toEqual(["provenance", "sample"])
  })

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
      "simFunctions",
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
    // Per-tx table (the "what each phase took, every tx" view): 2 send rows.
    expect(md).toContain("## Transactions (per-tx, ms)")
    expect(md).toContain("| # | flow | sim | enclave | sync | userWitgen | kernelWitgen | proving")
    expect(md).toContain("| 1 | send |")
    expect(md).toContain("| 2 | send |")
    // Rolling p50/p90 summary.
    expect(md).toContain("## send — p50/p90 (n=1)")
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

  // ── U4: per-function sim breakdown (docs/plans/2026-06-04-001) ──────────────

  function withSimFunctions(s: BenchmarkSample["simFunctions"]): BenchmarkSample {
    return { ...sample("send", { proving: 10 }), simFunctions: s }
  }

  it("renders both sim sub-tables in execution order with a clamped compute column", () => {
    const s = withSimFunctions({
      // Execution order: reset first, then transfer (NOT cost order).
      tee: [
        { name: "AssertedToken:reset_note_index", witgenMs: 10, oracleMs: 2 },
        { name: "AssertedToken:transfer_private_to_private", witgenMs: 100, oracleMs: 30 },
      ],
      preProve: [{ name: "AssertedToken:publish_da", witgenMs: 40, oracleMs: 5 }],
    })
    const { md, json } = serializeBenchmarkSample(s, PROVENANCE)

    expect(md).toContain("**simTee functions**")
    expect(md).toContain("**simPreProve functions**")
    expect(md).toContain("| # | fn | witgen ms | compute ms | oracle ms |")
    // Step-numbered, in execution order; compute = max(witgen − oracle, 0).
    expect(md).toContain("| 1 | AssertedToken:reset_note_index | 10.0 | 8.0 | 2.0 |")
    expect(md).toContain("| 2 | AssertedToken:transfer_private_to_private | 100.0 | 70.0 | 30.0 |")
    expect(md).toContain("| 1 | AssertedToken:publish_da | 40.0 | 35.0 | 5.0 |")
    // Execution order preserved (NOT sorted by cost): reset (#1) before transfer (#2),
    // even though transfer's witgen is higher.
    expect(md.indexOf("reset_note_index")).toBeLessThan(md.indexOf("transfer_private_to_private"))
    // JSON carries the structured array verbatim
    expect(JSON.parse(json).sample.simFunctions).toEqual(s.simFunctions)
  })

  it("clamps compute to 0 when oracleMs > witgenMs (no negative, raw values intact)", () => {
    const s = withSimFunctions({
      tee: [{ name: "AssertedToken:withdraw", witgenMs: 5, oracleMs: 99 }],
    })
    const { md, json } = serializeBenchmarkSample(s, PROVENANCE)
    expect(md).toContain("| 1 | AssertedToken:withdraw | 5.0 | 0.0 | 99.0 |")
    expect(JSON.parse(json).sample.simFunctions.tee[0]).toEqual({
      name: "AssertedToken:withdraw",
      witgenMs: 5,
      oracleMs: 99,
    })
  })

  it("renders only the present sub-table; keeps an empty leg in JSON but draws no table", () => {
    const s = withSimFunctions({
      tee: [],
      preProve: [{ name: "AssertedToken:publish_da", witgenMs: 7, oracleMs: 1 }],
    })
    const { md, json } = serializeBenchmarkSample(s, PROVENANCE)
    expect(md).not.toContain("**simTee functions**") // empty array → no table
    expect(md).toContain("**simPreProve functions**")
    const parsed = JSON.parse(json)
    expect(parsed.sample.simFunctions.tee).toEqual([]) // empty preserved in JSON
  })

  it("omits the breakdown entirely when simFunctions is absent (no stray headers)", () => {
    const { md, json } = serializeBenchmarkSample(sample("send", { proving: 10 }), PROVENANCE)
    expect(md).not.toContain("functions**")
    expect("simFunctions" in JSON.parse(json).sample).toBe(false)
  })

  it("privacy: a stray key on a simFunctions entry is dropped (closed-schema)", () => {
    const polluted = withSimFunctions({
      tee: [
        {
          name: "AssertedToken:claim",
          witgenMs: 3,
          oracleMs: 1,
          address: "0xvictim",
          oracles: { getNotes: { times: [1] } },
        } as unknown as SimFunctionTiming,
      ],
    })
    const { json } = serializeBenchmarkSample(polluted, PROVENANCE)
    expect(json).not.toContain("0xvictim")
    expect(json).not.toContain("getNotes")
    expect(json).not.toContain("oracles")
    const entry = JSON.parse(json).sample.simFunctions.tee[0]
    expect(Object.keys(entry).sort()).toEqual(["name", "oracleMs", "witgenMs"])
  })

  it("privacy: a non-allowlisted name handed straight to the serializer is redacted", () => {
    // Bypass the sdk extractor — inject a raw first-party-looking name directly.
    // The serializer must re-gate it (serializer-is-the-gate posture), not leak it.
    const polluted = withSimFunctions({
      tee: [
        { name: "PartnerThing:secret_feature", witgenMs: 10, oracleMs: 2 },
        { name: "AssertedToken:claim", witgenMs: 5, oracleMs: 1 }, // allowlisted → kept
      ],
    })
    const { md, json } = serializeBenchmarkSample(polluted, PROVENANCE)
    expect(json).not.toContain("PartnerThing")
    expect(json).not.toContain("secret_feature")
    expect(md).not.toContain("secret_feature")
    expect(json).toContain("<non-allowlisted>")
    expect(json).toContain("AssertedToken:claim") // allowlisted name survives
  })

  it("report-level: serializeBenchmarkReport sanitizes simFunctions on its samples too", () => {
    const b = new TxTimingBenchmark()
    b.add(sample("send", { proving: 5 })) // cold
    b.add(
      withSimFunctions({
        tee: [
          {
            name: "AssertedToken:transfer_private_to_private",
            witgenMs: 50,
            oracleMs: 9,
            recipient: "0xvictim",
          } as unknown as SimFunctionTiming,
        ],
      }),
    )
    const { json } = serializeBenchmarkReport(b.report(PROVENANCE))
    const parsed = JSON.parse(json)
    const withSf = parsed.samples.find((s: BenchmarkSample) => s.simFunctions)
    expect(withSf).toBeDefined()
    expect(withSf.simFunctions.tee[0]).toEqual({
      name: "AssertedToken:transfer_private_to_private",
      witgenMs: 50,
      oracleMs: 9,
    })
    expect(json).not.toContain("0xvictim") // stray key stripped in full report path
  })
})
