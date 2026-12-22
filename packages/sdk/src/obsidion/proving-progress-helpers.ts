import type { Logger } from "@aztec-labs/foundation/log"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { TxExecutionRequest, TxProvingResult } from "@aztec-labs/stdlib/tx"
import type { PXE } from "@aztec-labs/pxe/client/lazy"
import { ProvingStage } from "@obsidion/core/types"
import type { SendProgress } from "./sendTurns.js"

export async function proveTxWithProgress(
  pxe: Pick<PXE, "proveTx">,
  txRequest: TxExecutionRequest,
  proveOpts: { scopes: AztecAddress[]; senderForTags?: AztecAddress },
  opts?: {
    perfLog?: boolean
    logger?: Logger
    progress?: SendProgress
    operationId?: string
  },
): Promise<TxProvingResult> {
  if (opts?.operationId) opts.progress?.stage(ProvingStage.Simulating, opts.operationId)
  return pxe.proveTx(txRequest, proveOpts)
}

let perfLogOverride: boolean | undefined

export function setPerfLogFlag(on: boolean | undefined): void {
  perfLogOverride = on
}

export function readPerfLogFlag(): boolean {
  if (perfLogOverride !== undefined) return perfLogOverride
  if (typeof process !== "undefined" && process.env) {
    if (process.env.OBSIDION_PROVE_TX_PERF_LOGS === "true") return true
  }
  return false
}

let timingBenchOverride: boolean | (() => boolean) | undefined

export function setTimingBenchFlag(on: boolean | (() => boolean) | undefined): void {
  timingBenchOverride = on
}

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
  }
  return false
}
