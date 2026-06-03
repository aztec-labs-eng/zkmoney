// Single-flight benchmark run driver (docs/plans/2026-06-03-001, U6).
//
// Orchestrates N reps per flow against a known operationId, subscribes to the
// sdk `benchmarkRegistry` sink, feeds the U1 accumulator, and returns the
// report. Lives in front-core (above sdk): it both drives sdk sends (via
// caller-supplied per-rep runners) and feeds the front-core accumulator.
//
// Single-flight discipline (the registry + proving scope assume one tx in
// flight): the caller's `beforeRun` hook does the wallet-specific prep
// (`discardParkedProve()`, suspend disabled); each `runRep` MUST await the
// POST-SUBMIT inner promise (`sentTx` for send/withdraw/refund, `txHash` for
// claim; `createPaylinkContract` resolves post-submit) — NOT the synchronously
// returned `sendAndWait` wrapper, and NOT `txPromise` (which blocks on mining).
// Awaiting that promise both guarantees the prove leg contributed and clears
// the proving context before the next rep.

import type {
  BenchmarkFlow,
  BenchmarkProvenance,
  BenchmarkReport,
  BenchmarkSample,
  ThermalState,
} from "@obsidion/core/types"
import { benchmarkRegistry } from "@obsidion/sdk"
import { TxTimingBenchmark } from "./TxTimingBenchmark"

const ZERO_PHASES = {
  simTee: 0,
  simPreProve: 0,
  simulation: 0,
  enclave: 0,
  sync: 0,
  userWitgen: 0,
  kernelWitgen: 0,
  proving: 0,
}

function placeholderSample(
  flow: BenchmarkFlow,
  status: "incomplete" | "failed",
  note: string,
): BenchmarkSample {
  return { flow, phases: { ...ZERO_PHASES }, total: 0, unaccounted: 0, cold: false, status, note }
}

/** One flow to benchmark and how to run a single rep of it. */
export interface BenchmarkFlowSpec {
  flow: BenchmarkFlow
  reps: number
  /**
   * Dispatch ONE rep keyed by `operationId` (threaded into the send so the
   * TEE + prove legs correlate). Resolve with the submitted txHash
   * (post-`aztecNode.sendTx`, pre-mining), or `null` when the rep yielded no
   * valid tx (parked / no txHash). MUST await the post-submit inner promise,
   * never the sync wrapper or `txPromise` (see module header).
   */
  runRep: (operationId: string) => Promise<string | null>
}

export interface RunTimingBenchmarkOptions {
  /** Run-level provenance stamped onto the report. */
  provenance: BenchmarkProvenance
  /**
   * Wallet single-flight prep, run once before the loop: `discardParkedProve()`,
   * assert no parked slot, suspend disabled. Caller-supplied so the driver
   * stays decoupled from the wallet (front-core layering).
   */
  beforeRun?: () => void | Promise<void>
  /** Op-id minter (default: `${flow}-bench-${repIndex}`). */
  nextOperationId?: (flow: BenchmarkFlow, repIndex: number) => string
  /** Optional per-rep thermal probe (e.g. iOS `ProcessInfo.thermalState`). */
  readThermalState?: () => ThermalState | undefined
}

/**
 * Run the benchmark and return the report.
 *
 * Per rep: mint an op id, dispatch via `runRep`, then `abandon` the op id
 * (a finalized rep already cleared its registry entry → no-op; a single-leg
 * orphan from a parked/aborted rep is surfaced as `incomplete`). The sample
 * emitted during the rep window (single-flight ⇒ at most one) is fed to the
 * accumulator, which drops the first `ok` sample per flow (cold) and computes
 * p50/p90. A rep that emitted no sample is recorded as `failed` (threw) or
 * `incomplete` (parked / no txHash) so it never silently becomes zeros.
 *
 * Fail-loud: more than one non-`ok` sample aborts the whole run rather than
 * emit a misleading report.
 */
export async function runTimingBenchmark(
  specs: BenchmarkFlowSpec[],
  options: RunTimingBenchmarkOptions,
): Promise<BenchmarkReport> {
  const accumulator = new TxTimingBenchmark()
  // Single-flight ⇒ at most one sample is emitted per rep window; capture it.
  let pending: BenchmarkSample | undefined
  benchmarkRegistry.setSampleSink((s) => {
    pending = s
  })

  try {
    await options.beforeRun?.()
    const mint = options.nextOperationId ?? ((flow, i) => `${flow}-bench-${i}`)

    for (const spec of specs) {
      for (let i = 0; i < spec.reps; i++) {
        pending = undefined
        const operationId = mint(spec.flow, i)

        let txHash: string | null = null
        let threw = false
        try {
          txHash = await spec.runRep(operationId)
        } catch {
          threw = true
        }

        // Evict any single-leg orphan (parked / pre-submit error). A finalized
        // rep already deleted its entry (no-op); an orphan emits `incomplete`
        // into `pending`.
        benchmarkRegistry.abandon(operationId)

        let sample =
          pending ??
          placeholderSample(
            spec.flow,
            threw ? "failed" : "incomplete",
            threw ? "rep threw" : "no sample (parked / no txHash)",
          )

        if (options.readThermalState) {
          const thermalState = options.readThermalState()
          if (thermalState) sample = { ...sample, thermalState }
        }
        accumulator.add(sample)
        void txHash // submitted hash is not retained in the report (privacy)
      }
    }
  } finally {
    benchmarkRegistry.setSampleSink(undefined)
  }

  const samples = accumulator.getSamples()
  const nonOk = samples.filter((s) => s.status !== "ok")
  if (nonOk.length > 1) {
    throw new Error(
      `[TxTimingBenchmark] misconfigured run: ${nonOk.length} of ${samples.length} samples were ` +
        `incomplete/failed. Check the timing-bench flag is on (benchmark build), the fixtures are ` +
        `valid, and proofs are real (not a sim/fakeProofs build).`,
    )
  }

  return accumulator.report(options.provenance)
}
