// Per-operation benchmark registry (docs/plans/2026-06-03-001, U2). sdk-owned.
//
// Correlates the two instrumentation legs of a benchmarked tx — the TEE leg
// (`buildTeeOperation`: phases 1a/2) and the prove leg (`ObsidionWallet.sendTx`:
// phases 1b/3-6) — keyed by `options.operationId`. When BOTH legs have reported
// for an id, it auto-finalizes a core `BenchmarkSample` and emits it via the
// registered sink. No orchestrator owns the finalize, so coverage is
// orchestrator-independent (every flow runs `buildTeeOperation` + `sendTx`).
//
// Emits core DTOs only; never imports front-core. All public methods are
// defensively wrapped — a benchmark bug must NEVER throw into the real send.

import type { BenchmarkFlow, BenchmarkSample } from "@obsidion/core/types"

/** TEE-leg contribution (phases 1a + 2), from `buildTeeOperation`. */
export interface TeeLegContribution {
  flow: BenchmarkFlow
  simTee: number
  enclave: number
}

/** Prove-leg contribution (phases 1b + 3/4/5/6), from `sendTx` post-submit. */
export interface ProveLegContribution {
  flow: BenchmarkFlow
  simPreProve: number
  sync: number
  userWitgen: number
  kernelWitgen: number
  proving: number
  unaccounted: number
  /** true when prove-side stats were missing — finalizes as `incomplete`. */
  incomplete: boolean
}

export type BenchmarkSampleSink = (sample: BenchmarkSample) => void

interface PartialEntry {
  tee?: TeeLegContribution
  prove?: ProveLegContribution
  createdAt: number
}

/** Hard caps so a leaked single-leg op can never grow the map unbounded. */
const MAX_PARTIALS = 32
const PARTIAL_TTL_MS = 5 * 60 * 1000

function finalize(tee: TeeLegContribution, prove: ProveLegContribution): BenchmarkSample {
  const simulation = tee.simTee + prove.simPreProve
  const total =
    simulation + tee.enclave + prove.sync + prove.userWitgen + prove.kernelWitgen + prove.proving
  return {
    flow: prove.flow,
    phases: {
      simTee: tee.simTee,
      simPreProve: prove.simPreProve,
      simulation,
      enclave: tee.enclave,
      sync: prove.sync,
      userWitgen: prove.userWitgen,
      kernelWitgen: prove.kernelWitgen,
      proving: prove.proving,
    },
    total,
    unaccounted: prove.unaccounted,
    cold: false,
    status: prove.incomplete ? "incomplete" : "ok",
  }
}

/** Surface a single-leg orphan (abandoned / TTL-evicted) as `incomplete`. */
function finalizeOrphan(entry: PartialEntry): BenchmarkSample {
  const { tee, prove } = entry
  const simTee = tee?.simTee ?? 0
  const simPreProve = prove?.simPreProve ?? 0
  return {
    flow: prove?.flow ?? tee?.flow ?? "send",
    phases: {
      simTee,
      simPreProve,
      simulation: simTee + simPreProve,
      enclave: tee?.enclave ?? 0,
      sync: prove?.sync ?? 0,
      userWitgen: prove?.userWitgen ?? 0,
      kernelWitgen: prove?.kernelWitgen ?? 0,
      proving: prove?.proving ?? 0,
    },
    total: 0,
    unaccounted: 0,
    cold: false,
    status: "incomplete",
    note: `orphan: missing ${tee ? "prove" : "tee"} leg`,
  }
}

class BenchmarkRegistry {
  private readonly partials = new Map<string, PartialEntry>()
  private sink: BenchmarkSampleSink | undefined

  /** Register (or clear with `undefined`) the sample sink. */
  setSampleSink(sink: BenchmarkSampleSink | undefined): void {
    this.sink = sink
  }

  /** Contribute the TEE leg (phases 1a/2) for `operationId`. */
  contributeTee(operationId: string, data: TeeLegContribution): void {
    this.merge(operationId, (e) => {
      e.tee = data
    })
  }

  /** Contribute the prove leg (phases 1b/3-6) for `operationId`. */
  contributeProve(operationId: string, data: ProveLegContribution): void {
    this.merge(operationId, (e) => {
      e.prove = data
    })
  }

  private merge(operationId: string, apply: (e: PartialEntry) => void): void {
    try {
      this.evictStale()
      const entry = this.partials.get(operationId) ?? { createdAt: Date.now() }
      apply(entry)
      this.partials.set(operationId, entry)
      if (entry.tee && entry.prove) {
        this.partials.delete(operationId)
        this.emit(finalize(entry.tee, entry.prove))
      } else {
        this.enforceCap()
      }
    } catch {
      // Benchmark capture must never throw into the real send path.
    }
  }

  /**
   * Drop `operationId`'s partial. A single-leg orphan (the other leg never
   * arrived — e.g. a parked prove or a pre-submit error) is surfaced as an
   * `incomplete` sample so the driver can fail loud; a fully-finalized op is a
   * no-op (its entry was already deleted on finalize).
   */
  abandon(operationId: string): void {
    try {
      const entry = this.partials.get(operationId)
      if (!entry) return
      this.partials.delete(operationId)
      if (entry.tee || entry.prove) this.emit(finalizeOrphan(entry))
    } catch {
      // never throw into the caller
    }
  }

  private emit(sample: BenchmarkSample): void {
    try {
      this.sink?.(sample)
    } catch {
      // a misbehaving sink must not break capture
    }
  }

  private evictStale(): void {
    const now = Date.now()
    for (const [id, entry] of this.partials) {
      if (now - entry.createdAt > PARTIAL_TTL_MS) {
        this.partials.delete(id)
        this.emit(finalizeOrphan(entry))
      }
    }
  }

  private enforceCap(): void {
    while (this.partials.size > MAX_PARTIALS) {
      const oldest = this.partials.keys().next().value
      if (oldest === undefined) break
      const entry = this.partials.get(oldest)
      this.partials.delete(oldest)
      if (entry) this.emit(finalizeOrphan(entry))
    }
  }
}

/** Process-wide singleton — both instrumentation legs write into this. */
export const benchmarkRegistry = new BenchmarkRegistry()
