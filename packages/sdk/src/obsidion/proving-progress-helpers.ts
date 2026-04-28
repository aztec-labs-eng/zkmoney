import type { Logger } from "@aztec/foundation/log"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { TxExecutionRequest, TxProvingResult } from "@aztec/stdlib/tx"
import {
  ProvingStage,
  provingProgress,
  type ProvingProgressEvent,
} from "@obsidion/proving-progress"

type ProveTxFn = (
  txRequest: TxExecutionRequest,
  scopes: AztecAddress[],
) => Promise<TxProvingResult>

/**
 * Wraps a PXE proveTx call so progress emits land at the wallet boundary
 * rather than inside a forked PXE.
 *
 * Emits `simulating` start immediately before `pxe.proveTx`. The matching
 * `simulating` complete + `witgen` + `proving` events fire from the injected
 * prover (BBRNPrivateKernelProver on mobile). On non-mobile, the upstream
 * WASM prover does not emit, so progression is intentionally partial.
 */
export async function proveTxWithProgress(
  pxe: { proveTx: ProveTxFn },
  txRequest: TxExecutionRequest,
  scopes: AztecAddress[],
  _opts?: { perfLog?: boolean; logger?: Logger },
): Promise<TxProvingResult> {
  provingProgress.emitStageStart(ProvingStage.Simulating)
  return await pxe.proveTx(txRequest, scopes)
}

/**
 * Captures `[Perf][ProveTx]` bucket durations by subscribing to the
 * provingProgress singleton's stage events. Stable handler refs are bound
 * once in the constructor so off()-by-reference works correctly.
 *
 * Concurrent perf-log behavior is undefined: if two sendTx calls run with
 * perfLog=true at the same time, both accumulators see each other's events.
 * Production paths do not issue concurrent sendTx (UI modal blocks).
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
 * Reads the `proveTxPerfLogs` flag from any of the supported sources:
 *   1. process.env.OBSIDION_PROVE_TX_PERF_LOGS  (Node / backend)
 *   2. process.env.EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS  (Expo public env, inlined at build time)
 *   3. Constants.expoConfig.extra.proveTxPerfLogs  (app-config fallback, RN only)
 *
 * Default: false. Mobile users opt in via EXPO_PUBLIC_* or expo-config.extra.
 */
export function readPerfLogFlag(): boolean {
  if (typeof process !== "undefined" && process.env) {
    if (process.env.OBSIDION_PROVE_TX_PERF_LOGS === "true") return true
    if (process.env.EXPO_PUBLIC_OBSIDION_PROVE_TX_PERF_LOGS === "true") return true
  }
  return false
}
