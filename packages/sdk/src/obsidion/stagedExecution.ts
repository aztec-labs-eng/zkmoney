import {
  DA_GAS_PER_FIELD,
  L2_GAS_PER_PRIVATE_LOG,
  PRIVATE_LOG_SIZE_IN_FIELDS,
} from "@aztec-labs/constants"
import { Gas } from "@aztec-labs/stdlib/gas"
import type { ExecutionPayload, TxProvingResult } from "@aztec-labs/stdlib/tx"
import type { TxSimulationResultWithAppOffset } from "@aztec-labs/aztec.js/wallet"
import type { Hex } from "viem"

export interface DeclaredEffectDeltas {
  privateLogEmittedLengths: number[]
}

export interface FinalizedPayload {
  payload: ExecutionPayload
  gasDelta?: Gas
  finalizationRequests?: Hex[]
  verifyProven?: (provenTx: TxProvingResult) => Promise<void>
}

export type PayloadFinalizer = (
  simulationResult: TxSimulationResultWithAppOffset,
) => Promise<FinalizedPayload>

export class InvalidEffectDeltasError extends Error {
  override readonly name = "InvalidEffectDeltasError"
}

export function priceDeclaredEffectDeltas(deltas: DeclaredEffectDeltas | undefined): Gas {
  const lengths = deltas?.privateLogEmittedLengths ?? []
  if (lengths.length === 0) {
    return Gas.empty()
  }
  for (const len of lengths) {
    if (!Number.isInteger(len) || len < 1 || len > PRIVATE_LOG_SIZE_IN_FIELDS) {
      throw new InvalidEffectDeltasError(
        `Invalid declared private log emittedLength ${len}: must be an integer in [1, ${PRIVATE_LOG_SIZE_IN_FIELDS}]`,
      )
    }
  }
  const daFields = lengths.reduce((acc, len) => acc + len + 1, 0)
  return Gas.from({
    daGas: daFields * DA_GAS_PER_FIELD,
    l2Gas: lengths.length * L2_GAS_PER_PRIVATE_LOG,
  })
}

export class ProvenGasExceedsLimitsError extends Error {
  override readonly name = "ProvenGasExceedsLimitsError"
  constructor(public readonly gasUsed: Gas, public readonly gasLimits: Gas, detail: string) {
    super(
      `Proven tx gas exceeds the limits set at estimation time ` +
        `(used da=${gasUsed.daGas} l2=${gasUsed.l2Gas}, ` +
        `limits da=${gasLimits.daGas} l2=${gasLimits.l2Gas}). ${detail}`,
    )
  }
}

export function assertProvenGasWithinLimits(gasUsed: Gas, gasLimits: Gas, detail: string): void {
  if (gasUsed.daGas > gasLimits.daGas || gasUsed.l2Gas > gasLimits.l2Gas) {
    throw new ProvenGasExceedsLimitsError(gasUsed, gasLimits, detail)
  }
}
