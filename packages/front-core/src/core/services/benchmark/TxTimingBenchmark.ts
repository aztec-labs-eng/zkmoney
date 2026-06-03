// Time-performance benchmark aggregation (docs/plans/2026-06-03-001, U1).
//
// Node-testable accumulator + serializer for the wallet tx-cycle benchmark.
// Lives in front-core (above sdk): the sdk-owned registry emits core
// `BenchmarkSample` DTOs, the mobile driver feeds them here, and this layer
// computes drop-cold / thermal-stratified p50/p90 per flow and renders the
// md+JSON report. Pure aggregation — no contract calls, no platform deps.

import type {
  BenchmarkFlow,
  BenchmarkProvenance,
  BenchmarkReport,
  BenchmarkSample,
  FlowSummary,
  PhaseDurations,
  PhaseStat,
} from "@obsidion/core/types"

/** Phase fields in display order (matches the 6-phase model + the two sims). */
const PHASE_KEYS: readonly (keyof PhaseDurations)[] = [
  "simTee",
  "simPreProve",
  "simulation",
  "enclave",
  "sync",
  "userWitgen",
  "kernelWitgen",
  "proving",
] as const

/** Thermal states whose samples are excluded from the percentile stats. */
const NON_NOMINAL_THERMAL: ReadonlySet<string> = new Set(["serious", "critical"])

/**
 * Linear-interpolated percentile (type-7 / Excel `PERCENTILE.INC`). `p` in
 * [0,1]. Returns 0 for an empty array (callers guard with `n`).
 */
function percentile(sortedAsc: readonly number[], p: number): number {
  if (sortedAsc.length === 0) return 0
  if (sortedAsc.length === 1) return sortedAsc[0]!
  const rank = p * (sortedAsc.length - 1)
  const lo = Math.floor(rank)
  const hi = Math.ceil(rank)
  if (lo === hi) return sortedAsc[lo]!
  return sortedAsc[lo]! + (rank - lo) * (sortedAsc[hi]! - sortedAsc[lo]!)
}

/** Reconstruct phases from declared keys only (privacy: drop any stray keys). */
function sanitizePhases(p: PhaseDurations): PhaseDurations {
  return {
    simTee: p.simTee,
    simPreProve: p.simPreProve,
    simulation: p.simulation,
    enclave: p.enclave,
    sync: p.sync,
    userWitgen: p.userWitgen,
    kernelWitgen: p.kernelWitgen,
    proving: p.proving,
  }
}

/** Reconstruct a sample from declared keys only (privacy gate by construction). */
function sanitizeSample(s: BenchmarkSample): BenchmarkSample {
  const out: BenchmarkSample = {
    flow: s.flow,
    phases: sanitizePhases(s.phases),
    total: s.total,
    unaccounted: s.unaccounted,
    cold: s.cold,
    status: s.status,
  }
  if (s.thermalState !== undefined) out.thermalState = s.thermalState
  if (s.note !== undefined) out.note = s.note
  return out
}

/** Reconstruct a per-phase stat from declared keys only. */
function sanitizePhaseStat(s: PhaseStat): PhaseStat {
  return { p50: s.p50, p90: s.p90, min: s.min, max: s.max, n: s.n }
}

/** Reconstruct a flow summary from declared keys only (privacy gate by construction). */
function sanitizeFlowSummary(s: FlowSummary): FlowSummary {
  const phases = {} as Record<keyof PhaseDurations, PhaseStat>
  for (const key of PHASE_KEYS) phases[key] = sanitizePhaseStat(s.phases[key])
  return { flow: s.flow, n: s.n, phases, thermalWarning: s.thermalWarning }
}

/** Reconstruct provenance from declared keys only (privacy gate by construction). */
function sanitizeProvenance(p: BenchmarkProvenance): BenchmarkProvenance {
  const out: BenchmarkProvenance = {
    buildMode: p.buildMode,
    aztecVersion: p.aztecVersion,
    oxideEnabled: p.oxideEnabled,
    accountMode: p.accountMode,
    timestampMs: p.timestampMs,
  }
  if (p.deviceModel !== undefined) out.deviceModel = p.deviceModel
  if (p.soc !== undefined) out.soc = p.soc
  if (p.iosVersion !== undefined) out.iosVersion = p.iosVersion
  if (p.commitSha !== undefined) out.commitSha = p.commitSha
  return out
}

/**
 * Accumulates `BenchmarkSample`s across a run and computes per-flow stats.
 *
 * - The **first `ok` sample per flow** is marked `cold` (first-run CRS-init
 *   overhead) and dropped from the stats. Cold assignment is accumulator-owned
 *   — the emitter's `cold` value is overwritten.
 * - `summary()` computes p50/p90/min/max/n over `ok`, non-cold,
 *   nominal-thermal samples, grouped by flow; samples at `serious`/`critical`
 *   thermal state are excluded and surfaced via `thermalWarning`.
 */
export class TxTimingBenchmark {
  private readonly samples: BenchmarkSample[] = []
  private readonly firstOkSeen = new Set<BenchmarkFlow>()

  /** Record a sample (the first `ok` per flow is auto-marked `cold`). */
  add(sample: BenchmarkSample): void {
    const isFirstOk = sample.status === "ok" && !this.firstOkSeen.has(sample.flow)
    if (isFirstOk) this.firstOkSeen.add(sample.flow)
    this.samples.push({ ...sample, cold: isFirstOk })
  }

  /** All recorded samples in insertion order (cold flags assigned). */
  getSamples(): BenchmarkSample[] {
    return this.samples.map((s) => ({ ...s }))
  }

  /** Per-flow summary. A flow that appeared but has no eligible (ok, non-cold)
   *  sample yields an `n: 0` entry with zeroed stats — never a divide-by-zero. */
  summary(): FlowSummary[] {
    const seenFlows: BenchmarkFlow[] = []
    const eligible = new Map<BenchmarkFlow, BenchmarkSample[]>()
    for (const s of this.samples) {
      if (!seenFlows.includes(s.flow)) seenFlows.push(s.flow)
      if (s.status !== "ok" || s.cold) continue
      const list = eligible.get(s.flow) ?? []
      list.push(s)
      eligible.set(s.flow, list)
    }

    return seenFlows.map((flow) => {
      const all = eligible.get(flow) ?? []
      const nominal = all.filter(
        (s) => s.thermalState === undefined || !NON_NOMINAL_THERMAL.has(s.thermalState),
      )
      const phases = {} as Record<keyof PhaseDurations, PhaseStat>
      for (const key of PHASE_KEYS) {
        const values = nominal.map((s) => s.phases[key]).sort((a, b) => a - b)
        phases[key] = {
          p50: percentile(values, 0.5),
          p90: percentile(values, 0.9),
          min: values.length ? values[0]! : 0,
          max: values.length ? values[values.length - 1]! : 0,
          n: values.length,
        }
      }
      return { flow, n: nominal.length, phases, thermalWarning: nominal.length < all.length }
    })
  }

  /** Build the full report DTO (provenance + summaries + sanitized samples). */
  report(provenance: BenchmarkProvenance): BenchmarkReport {
    return {
      provenance: sanitizeProvenance(provenance),
      summaries: this.summary(),
      samples: this.getSamples().map(sanitizeSample),
    }
  }
}

function fmt(n: number): string {
  return n.toFixed(1)
}

/**
 * Serialize a report to md + JSON. This is the privacy gate: it re-sanitizes
 * its input to declared schema keys ONLY (provenance + each sample), so even a
 * caller that hands in a raw/polluted `BenchmarkReport` to this public entry
 * point cannot leak tx payload, address, txHash, or oracle/RPC names —
 * provenance, summaries, and every sample are all reconstructed from declared
 * keys only.
 */
export function serializeBenchmarkReport(report: BenchmarkReport): {
  md: string
  json: string
} {
  const safe: BenchmarkReport = {
    provenance: sanitizeProvenance(report.provenance),
    summaries: report.summaries.map(sanitizeFlowSummary),
    samples: report.samples.map(sanitizeSample),
  }
  const p = safe.provenance
  const lines: string[] = []
  lines.push("# Tx Timing Benchmark", "")
  const device = [p.deviceModel, p.soc && `(${p.soc})`, p.iosVersion && `iOS ${p.iosVersion}`]
    .filter(Boolean)
    .join(" ")
  if (device) lines.push(`- Device: ${device}`)
  lines.push(
    `- Build: ${p.buildMode}, Aztec ${p.aztecVersion}, Oxide ${
      p.oxideEnabled ? "on" : "off"
    }, account ${p.accountMode}`,
  )
  if (p.commitSha) lines.push(`- Commit: ${p.commitSha}`)
  lines.push(`- Captured: ${new Date(p.timestampMs).toISOString()}`, "")

  for (const s of safe.summaries) {
    lines.push(
      `## ${s.flow} (n=${s.n})${s.thermalWarning ? " ⚠ thermal-throttled samples excluded" : ""}`,
    )
    lines.push("")
    lines.push("| Phase | p50 (ms) | p90 (ms) | min | max |")
    lines.push("|-------|---------:|---------:|----:|----:|")
    for (const key of PHASE_KEYS) {
      const st = s.phases[key]
      lines.push(`| ${key} | ${fmt(st.p50)} | ${fmt(st.p90)} | ${fmt(st.min)} | ${fmt(st.max)} |`)
    }
    lines.push("")
  }

  return { md: lines.join("\n"), json: JSON.stringify(safe, null, 2) }
}
