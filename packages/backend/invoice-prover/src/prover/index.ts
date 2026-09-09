/**
 * The seam the circuit drops into.
 *
 * A prover takes a fully built witness and returns a proof. There is no third outcome: a prover
 * that cannot prove refuses, and the service answers 503. Nothing here may ever compute a claim
 * off-circuit and return it as a result — the whole value of this service is that its output was
 * checked by a verifier that does not trust it.
 */

import type { InvoiceProverConfig } from "../config.js"
import type { ProveWitness } from "../witness/build.js"
import { bbProver } from "./bb.js"
import { unavailableProver } from "./unavailable.js"

export interface Proof {
  /** The proof as 32-byte field hexes. */
  proof: string[]
  /**
   * The circuit's public inputs, positionally: `now` first as the only supplied one, then
   * InvoiceClaim in declaration order.
   */
  publicInputs: string[]
}

export interface Prover {
  /** What is loaded, for /health. Null when nothing is. */
  readonly circuit: string | null
  prove(witness: ProveWitness): Promise<Proof>
}

export function selectProver(config: InvoiceProverConfig): Prover {
  return config.circuitArtifactPath
    ? bbProver(config.circuitArtifactPath, config.verifierTarget)
    : unavailableProver()
}

export type { ProveWitness }
