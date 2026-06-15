// Ambient benchmark recorder (docs/plans/2026-06-03-001, U7 — per-tx capture).
//
// Where `runTimingBenchmark` runs SCRIPTED reps, this records the user's REAL
// transactions: it subscribes to the sdk `benchmarkRegistry` sink once (at app
// boot, behind the flag) and, after EVERY finalized tx of ANY flow
// (send/withdraw/paylink create/claim/refund), accumulates the sample and
// re-persists the growing report. The caller supplies `persist` (mobile writes
// md+JSON via react-native-fs) and run-level `provenance`.
//
// All work is wrapped — the recorder must never disrupt a real send.

import type { BenchmarkProvenance, BenchmarkReport, BenchmarkSample } from "@obsidion/core/types"
import { benchmarkRegistry } from "@obsidion/sdk"
import { TxTimingBenchmark } from "./TxTimingBenchmark"

export interface BenchmarkRecorderDeps {
  /** Run-level provenance (stamped once for the session's report). */
  provenance: BenchmarkProvenance
  /**
   * Persist a finalized tx. Called once per tx with the just-recorded sample
   * (its `cold` flag already assigned by the accumulator) and the rolling
   * accumulated report. Mobile writes a per-tx, cold-aware file from `sample`;
   * `report` is available if a caller also wants a rolling summary.
   */
  persist: (sample: BenchmarkSample, report: BenchmarkReport) => void | Promise<void>
}

/**
 * Subscribes to the benchmark registry and re-persists the accumulated report
 * after each finalized tx. Single-flight (the wallet gates one tx at a time),
 * so samples arrive serially. Owns the registry's single sample sink while
 * active — do not run alongside `runTimingBenchmark` (which also claims it).
 */
export class BenchmarkRecorder {
  private readonly accumulator = new TxTimingBenchmark()
  private active = false

  constructor(private readonly deps: BenchmarkRecorderDeps) {}

  /** Begin recording (idempotent). */
  start(): void {
    if (this.active) return
    this.active = true
    benchmarkRegistry.setSampleSink((sample) => {
      void this.handle(sample)
    })
  }

  /** Stop recording and release the sink (idempotent). */
  stop(): void {
    if (!this.active) return
    this.active = false
    benchmarkRegistry.setSampleSink(undefined)
  }

  /** The rolling report so far (e.g. for an on-demand share/export). */
  currentReport(): BenchmarkReport {
    return this.accumulator.report(this.deps.provenance)
  }

  private async handle(sample: BenchmarkSample): Promise<void> {
    try {
      // `add` returns the stored sample with its assigned `cold` flag.
      const stored = this.accumulator.add(sample)
      const report = this.accumulator.report(this.deps.provenance)
      await this.deps.persist(stored, report)
    } catch {
      // A recorder failure must never disrupt the app's real send path.
    }
  }
}
