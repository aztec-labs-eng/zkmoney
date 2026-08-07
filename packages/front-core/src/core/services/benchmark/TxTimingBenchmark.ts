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
  SimFunctionTiming,
} from "@obsidion/core/types"
import { normalizeFunctionName, NON_ALLOWLISTED } from "@obsidion/sdk"

/** Phase fields in display order (the 6-phase single-sim model, in flow order). */
const PHASE_KEYS: readonly (keyof PhaseDurations)[] = [
  "sync",
  "simulation",
  "enclave",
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

/**
 * Reconstruct phases from declared keys only (privacy: drop any stray keys).
 * Defensively total: a raw report fed to the public serializer may carry a
 * partial/foreign phase object (e.g. hand-edited or truncated old captures) —
 * non-number fields coerce to 0 instead of letting `fmt(undefined)` throw.
 */
function sanitizePhases(p: PhaseDurations): PhaseDurations {
  const num = (v: number): number => (typeof v === "number" ? v : 0)
  return {
    sync: num(p.sync),
    simulation: num(p.simulation),
    enclave: num(p.enclave),
    userWitgen: num(p.userWitgen),
    kernelWitgen: num(p.kernelWitgen),
    proving: num(p.proving),
  }
}

/**
 * Reconstruct the optional per-function sim breakdown from declared keys only
 * (privacy gate by construction — drops any stray key, incl. a leaked `oracles`
 * record). The `name` is ALSO re-gated through the sdk first-party allowlist
 * (`normalizeFunctionName`), so even a raw/polluted sample handed straight to a
 * public serializer (bypassing the sdk extractor) can never emit a
 * non-allowlisted function name — the serializer is itself the gate, matching
 * the provenance/sample posture. Idempotent on already-normalized names. A
 * defined-but-empty array is preserved. Non-array shapes never reach here —
 * `sanitizeSample` gates on `Array.isArray` (a legacy two-leg
 * `{ tee, preProve }` object from a pre-single-sim capture replayed through
 * the public serializer is treated as ABSENT, not as "stats observed, no
 * rows").
 */
function sanitizeSimFunctions(
  sf: NonNullable<BenchmarkSample["simFunctions"]>,
): NonNullable<BenchmarkSample["simFunctions"]> {
  // Defensively total per entry: a raw/polluted public-serializer input
  // (non-string name, non-numeric ms) is coerced rather than throwing —
  // the serializer gate must not crash on garbage. Typed callers are unaffected.
  const one = (f: SimFunctionTiming): SimFunctionTiming => ({
    name: typeof f?.name === "string" ? normalizeFunctionName(f.name) : NON_ALLOWLISTED,
    witgenMs: typeof f?.witgenMs === "number" ? f.witgenMs : 0,
    oracleMs: typeof f?.oracleMs === "number" ? f.oracleMs : 0,
  })
  return sf.map(one)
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
  if (typeof s.notesUsed === "number") out.notesUsed = s.notesUsed
  // Array.isArray (not just !== undefined): a legacy pre-single-sim capture
  // carried simFunctions as a { tee, preProve } object — replayed through the
  // public serializer it must read as "no sim stats" (key omitted), never as
  // a present-but-empty breakdown.
  if (Array.isArray(s.simFunctions)) out.simFunctions = sanitizeSimFunctions(s.simFunctions)
  return out
}

/**
 * Reconstruct a per-phase stat from declared keys only. Defensively total:
 * a raw report's summary may lack a phase entirely (old/foreign column sets)
 * — `s` can be undefined at runtime despite the type, and non-number fields
 * coerce to 0.
 */
function sanitizePhaseStat(s: PhaseStat): PhaseStat {
  const num = (v: number): number => (typeof v === "number" ? v : 0)
  return { p50: num(s?.p50), p90: num(s?.p90), min: num(s?.min), max: num(s?.max), n: num(s?.n) }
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

  /**
   * Record a sample (the first `ok` per flow is auto-marked `cold`). Returns
   * the stored sample with its assigned `cold` flag, so callers can persist the
   * single tx (e.g. to a per-tx, cold-aware file) without re-deriving cold.
   */
  add(sample: BenchmarkSample): BenchmarkSample {
    const isFirstOk = sample.status === "ok" && !this.firstOkSeen.has(sample.flow)
    if (isFirstOk) this.firstOkSeen.add(sample.flow)
    const stored = { ...sample, cold: isFirstOk }
    this.samples.push(stored)
    return stored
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
 * Render the per-function sim sub-table (md), in **execution order** (the
 * order upstream emits the per-function steps; the extractor preserves it as
 * first-seen order). `compute ms = max(witgenMs − oracleMs, 0)` — a defensive
 * clamp, since upstream may report witgen exclusive of nested calls
 * (oracleMs is NOT a guaranteed subset of witgenMs). No-op for an
 * absent/empty array.
 */
function renderSimFnTable(
  lines: string[],
  title: string,
  fns: SimFunctionTiming[] | undefined,
): void {
  if (!fns || fns.length === 0) return
  lines.push(`**${title}**`, "")
  lines.push("| # | fn | witgen ms | compute ms | oracle ms |", "|--:|----|---:|---:|---:|")
  fns.forEach((f, i) => {
    const compute = Math.max(f.witgenMs - f.oracleMs, 0)
    lines.push(
      `| ${i + 1} | ${f.name} | ${fmt(f.witgenMs)} | ${fmt(compute)} | ${fmt(f.oracleMs)} |`,
    )
  })
  lines.push("")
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

  // Per-tx table — one row per recorded tx with each phase's wall-clock. This
  // is the "what each phase took, every tx" view (the rolling p50/p90 summaries
  // below aggregate it). `cold` rows are the dropped first-run-per-flow samples.
  if (safe.samples.length > 0) {
    lines.push("## Transactions (per-tx, ms)", "")
    lines.push(
      "| # | flow | sync | sim | enclave | userWitgen | kernelWitgen | proving | total | status |",
    )
    lines.push(
      "|--:|------|-----:|----:|--------:|-----------:|-------------:|--------:|------:|--------|",
    )
    safe.samples.forEach((s, i) => {
      const ph = s.phases
      const status = `${s.status}${s.cold ? " (cold)" : ""}${
        s.thermalState && s.thermalState !== "nominal" ? ` ⚠${s.thermalState}` : ""
      }`
      lines.push(
        `| ${i + 1} | ${s.flow} | ${fmt(ph.sync)} | ${fmt(ph.simulation)} | ${fmt(
          ph.enclave,
        )} | ${fmt(ph.userWitgen)} | ${fmt(ph.kernelWitgen)} | ${fmt(ph.proving)} | ${fmt(
          s.total,
        )} | ${status} |`,
      )
    })
    lines.push("")
  }

  // Rolling p50/p90 summary per flow (over ok, non-cold, nominal-thermal).
  for (const s of safe.summaries) {
    lines.push(
      `## ${s.flow} — p50/p90 (n=${s.n})${
        s.thermalWarning ? " ⚠ thermal-throttled samples excluded" : ""
      }`,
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

/**
 * Serialize a SINGLE tx to md + JSON — the per-tx report written one-file-per-tx
 * by the ambient recorder. Same privacy gate as the full serializer: the sample
 * and provenance are reconstructed from declared keys only.
 */
export function serializeBenchmarkSample(
  sample: BenchmarkSample,
  provenance: BenchmarkProvenance,
): { md: string; json: string } {
  const s = sanitizeSample(sample)
  const p = sanitizeProvenance(provenance)
  const ph = s.phases
  const thermal = s.thermalState && s.thermalState !== "nominal" ? ` ⚠${s.thermalState}` : ""

  const lines: string[] = []
  lines.push(`# Tx Timing — ${s.flow}${s.cold ? " (cold)" : ""}`, "")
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
  lines.push(`- Status: ${s.status}${thermal}`, "")
  lines.push("| Phase | ms |", "|-------|---:|")
  lines.push(`| sync | ${fmt(ph.sync)} |`)
  lines.push(`| simulation | ${fmt(ph.simulation)} |`)
  lines.push(`| enclave | ${fmt(ph.enclave)} |`)
  lines.push(`| userWitgen | ${fmt(ph.userWitgen)} |`)
  lines.push(`| kernelWitgen | ${fmt(ph.kernelWitgen)} |`)
  lines.push(`| proving | ${fmt(ph.proving)} |`)
  lines.push(`| **total** | ${fmt(s.total)} |`)
  lines.push(`| (unaccounted) | ${fmt(s.unaccounted)} |`, "")

  // Optional per-function drill-down of the single simulation
  // (docs/plans/2026-06-04-001). Omitted when absent/empty.
  if (s.simFunctions) {
    renderSimFnTable(lines, "simulation functions", s.simFunctions)
  }

  return { md: lines.join("\n"), json: JSON.stringify({ provenance: p, sample: s }, null, 2) }
}
