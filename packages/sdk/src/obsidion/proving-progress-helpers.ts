import type { Logger } from "@aztec/foundation/log"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { TxExecutionRequest, TxProvingResult } from "@aztec/stdlib/tx"
import {
  ProvingStage,
  provingProgress,
  type ProvingProgressEvent,
} from "@obsidion/proving-progress"

import { makeAbortError } from "./cancel/abort.js"
import { syncPXE } from "./pxeSync.js"

type ProveTxFn = (
  txRequest: TxExecutionRequest,
  opts: { scopes: AztecAddress[]; senderForTags?: AztecAddress },
) => Promise<TxProvingResult>

/**
 * Defensive abort-check helper used by the wallet's `withProvingScope` body
 * and by `proveTxWithProgress` at the pre/post `pxe.proveTx` seams.
 *
 * If the registered `ProvingOperationContext`'s abort signal fired, throws an
 * `AbortError` (via {@link makeAbortError}). The wallet's outer `sendTx` catch
 * recognizes this by `(err as Error).name === "AbortError"` and emits
 * `terminal-state: cancelled-local` for the `send` kind.
 */
export function throwIfCancelled(): void {
  const ctx = provingProgress.getCurrentOperationContext()
  if (ctx?.abortController.signal.aborted) {
    throw makeAbortError()
  }
}

/**
 * Wraps a PXE proveTx call so progress emits land at the wallet boundary
 * rather than inside a forked PXE.
 *
 * Emits `simulating` start immediately before `pxe.proveTx`. The matching
 * `simulating` complete + `witgen` + `proving` events fire from the injected
 * prover (BBRNPrivateKernelProver on mobile). On non-mobile, the upstream
 * WASM prover does not emit, so progression is intentionally partial.
 *
 * Emits an explicit pre- and post-`pxe.proveTx` abort check. The
 * pre-check rejects the cooperative cancel before any expensive work begins;
 * the post-check rejects the cancel that arrived during proving so the
 * caller's submit path is not entered. The mobile prover/simulator
 * also throws `AbortError` from inside `proveTx` itself when the signal
 * fires mid-circuit; this helper handles the cooperative-abort case
 * (no native injection) symmetrically.
 */
export async function proveTxWithProgress(
  pxe: { proveTx: ProveTxFn; sync?: () => Promise<void> },
  txRequest: TxExecutionRequest,
  proveOpts: { scopes: AztecAddress[]; senderForTags?: AztecAddress },
  opts?: {
    perfLog?: boolean
    logger?: Logger
    /**
     * Sync the PXE before proving (manual-sync discipline, see `pxeSync.ts`).
     * Prove paths that run OUTSIDE `ObsidionWallet.sendTx` — recovery,
     * cancel, speed-up, test wallets — pass `true`: with `autoSync: false`
     * the PXE no longer syncs inside `proveTx`, and settled-state reads
     * (e.g. recovery's init-nullifier membership witness) fail against a
     * stale anchor block. `sendTx`'s internal call omits it — its single
     * top-of-send sync already covers simulation, finalize, and proving.
     */
    sync?: boolean
  },
): Promise<TxProvingResult> {
  // Pass the registered op id so consumers (the synth-row stage-feed bridge,
  // the per-op stage snapshot) can correlate this stage event to a specific
  // in-flight tx. Falls back to undefined when called outside a scope (which
  // doesn't happen on the wallet's main path, but stays defensive).
  const opId = provingProgress.getCurrentOperationContext()?.operationId
  provingProgress.emitStageStart(ProvingStage.Simulating, opId)
  try {
    // Pre-prove abort seam. Must run AFTER the stage emit so a UI that
    // briefly shows "Simulating…" before cancel detection still clears via
    // the catch-block's `emitReset`.
    throwIfCancelled()
    if (opts?.sync) {
      // Inside the try so a failure (or a cancel that lands during the sync
      // wait) clears the Simulating stage via the catch-block's `emitReset`.
      await syncPXE(pxe)
    }
    const result = await pxe.proveTx(txRequest, proveOpts)
    // Post-prove abort seam. The native prover may have already thrown
    // its own AbortError; if not, the cooperative-cancel path lands here.
    throwIfCancelled()
    return result
  } catch (err) {
    provingProgress.emitReset()
    throw err
  }
}

/**
 * Captures `[Perf][ProveTx]` bucket durations by subscribing to the
 * provingProgress singleton's stage events. Stable handler refs are bound
 * once in the constructor so off()-by-reference works correctly.
 *
 * Single-tx-in-flight assumption: the wallet UI gates sendTx behind a modal,
 * so only one tx is ever proving at a time. The accumulator does not
 * disambiguate events across concurrent txs — running two sendTx calls in
 * parallel will cross-contaminate timestamps. This is intentional; relax it
 * only if the UI ever permits concurrent proving.
 */
export class PerfBucketAccumulator {
  private starts: Partial<Record<ProvingStage, number>> = {}
  private ends: Partial<Record<ProvingStage, number>> = {}
  private readonly onStart: (e: ProvingProgressEvent) => void
  private readonly onComplete: (e: { stage: ProvingStage }) => void

  constructor() {
    this.onStart = (e) => {
      this.starts[e.stage] = e.startTime
    }
    this.onComplete = (e) => {
      this.ends[e.stage] = Date.now()
    }
  }

  subscribe(): void {
    provingProgress.on("stage-start", this.onStart)
    provingProgress.on("stage-complete", this.onComplete)
  }

  unsubscribe(): void {
    provingProgress.off("stage-start", this.onStart)
    provingProgress.off("stage-complete", this.onComplete)
  }

  snapshot(): { sim: number; witgen: number; prove: number } {
    return {
      sim: durationOf(this.starts[ProvingStage.Simulating], this.ends[ProvingStage.Simulating]),
      witgen: durationOf(this.starts[ProvingStage.Witgen], this.ends[ProvingStage.Witgen]),
      prove: durationOf(this.starts[ProvingStage.Proving], this.ends[ProvingStage.Proving]),
    }
  }
}

function durationOf(start: number | undefined, end: number | undefined): number {
  if (start === undefined || end === undefined) return 0
  return Math.max(0, end - start)
}

/**
 * Reads the `proveTxPerfLogs` flag from environment variables:
 *   1. process.env.OBSIDION_PROVE_TX_PERF_LOGS  (Node / backend)
 *   2. process.env.EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS  (Expo public env, inlined at build time)
 *
 * Default: false. Mobile users opt in via EXPO_PUBLIC_*.
 */
export function readPerfLogFlag(): boolean {
  if (typeof process !== "undefined" && process.env) {
    if (process.env.OBSIDION_PROVE_TX_PERF_LOGS === "true") return true
    if (process.env.EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS === "true") return true
  }
  return false
}

/**
 * Runtime override for {@link readTimingBenchFlag}, for hosts without a build-time env.
 * A predicate is re-evaluated on every read — the browser wallet passes its live
 * analytics-consent gate, so capture follows the user's consent toggle.
 */
let timingBenchOverride: boolean | (() => boolean) | undefined

export function setTimingBenchFlag(on: boolean | (() => boolean) | undefined): void {
  timingBenchOverride = on
}

/**
 * Reads the dedicated time-performance benchmark flag (docs/plans/2026-06-03-001):
 *   1. the {@link setTimingBenchFlag} runtime override, when set
 *   2. process.env.OBSIDION_TX_TIMING_BENCH  (Node / tests)
 *   3. process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH  (Expo public env, inlined at build time)
 *
 * Independent of {@link readPerfLogFlag}. Default: false. When off, the
 * benchmark instrumentation in `ObsidionWallet.sendTx` / `buildTeeOperation`
 * is fully bypassed (no spans, no registry writes). A HARD release-build guard
 * (wallet-mobile `config.ts`) prevents this flag shipping active in a
 * non-benchmark production build.
 */
export function readTimingBenchFlag(): boolean {
  if (typeof timingBenchOverride === "function") {
    try {
      return timingBenchOverride()
    } catch {
      return false
    }
  }
  if (timingBenchOverride !== undefined) return timingBenchOverride
  if (typeof process !== "undefined" && process.env) {
    if (process.env.OBSIDION_TX_TIMING_BENCH === "true") return true
    if (process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH === "true") return true
  }
  return false
}
