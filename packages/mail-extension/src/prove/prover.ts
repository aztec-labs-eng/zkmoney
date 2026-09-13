/**
 * Proving, behind one interface.
 *
 * The extension hands over the delivered bytes and gets a proof back. Where the proving happens is
 * not part of that contract: today it is `@obsidion/invoice-prover` over HTTP, and a local prover
 * in the browser would be a different `ProverTransport` and nothing else. `src/prove/index.ts`
 * chooses one from stored config, so the swap is a setting, not a rewrite.
 *
 * The prover is trusted for availability and never for correctness. It re-verifies the signature,
 * re-derives every anchor and supplies `now` from its own clock, so nothing here asserts anything
 * about the message it sends and the only figures worth recording are ones a proof published.
 */

/** Browser default or an explicit setting; discovered/fallback also describe older saved jobs. */
export type ProverVia = "default" | "configured" | "discovered" | "fallback"

export interface ProverConfig {
  /** The privacy decision: `remote` sends the message to `@obsidion/invoice-prover`. */
  where: "remote" | "local"
  /** Origin of `@obsidion/invoice-prover`. Unused when proving locally. */
  baseUrl?: string
  authToken?: string
}

export interface ProveInput {
  /** The message exactly as delivered. Anything else has no valid witness. */
  message: Uint8Array
  /** A checked hint the prover re-derives and compares. Never a source of truth. */
  anchors?: { candidateOffsets?: number[] }
}

/** What one proof published. Fields are the circuit's, undecoded: hex, as a verifier reads them. */
export interface ProofResponse {
  /** The prover's clock, in seconds, as it went into the proof. */
  now: number
  proof: string[]
  publicInputFields: string[]
  publicInputs: Record<string, string>
}

export interface ProverTransport {
  prove(input: ProveInput): Promise<ProofResponse>
}

/**
 * A prove call that produced no proof. `reason` names the cause in the prover's own words, with
 * its status where it answered; `retryable` says whether the same call could go differently: an
 * unreachable prover is a job to run again, a 409 anchor mismatch is a job to stop running.
 */
export class ProveFailure extends Error {
  constructor(
    readonly reason: string,
    readonly retryable: boolean,
    readonly status: number | null = null,
  ) {
    super(reason)
    this.name = "ProveFailure"
  }
}
