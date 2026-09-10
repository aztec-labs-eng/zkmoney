/**
 * Proving in the browser, behind the same `ProverTransport` the HTTP prover implements.
 *
 * This is the whole point of the tree. The remote prover works and is faster, but it reads the
 * message; this one does not, because the bytes never leave the extension. Nothing else about the
 * contract changes — `src/prove/index.ts` picks one from stored config, and no caller knows which.
 *
 * `proveInDocument` waits out the whole tree on one message. That suits a caller that can wait
 * minutes and is fatal in a service worker, which is killed while it waits — `src/prove/queue/` is
 * the path that survives that, and what the pay page uses.
 *
 * The signed body is the caller's to supply. Which bytes a signature covers is a DKIM question —
 * the `c=` canonicalization, the `l=` length tag, the MIME boundary — and `@obsidion/mail-core`
 * already answers it (`canonicalizeBody`, `parseDkimSignature`). Guessing at it here would be a
 * second answer that could disagree with the one the verifier uses.
 */

import { proveInDocument } from "./offscreen/client"
import { ProveFailure, type ProofResponse, type ProveInput, type ProverTransport } from "./prover"

export interface LocalProverOptions {
  /** The bytes `bh=` covers, from `@obsidion/mail-core`. */
  signedBody: (message: Uint8Array) => Uint8Array
  onProgress?: (done: number, total: number, label: string) => void
}

export function createLocalProver(options: LocalProverOptions): ProverTransport {
  return {
    async prove({ message }: ProveInput): Promise<ProofResponse> {
      const now = Math.floor(Date.now() / 1000)
      try {
        const result = await proveInDocument(options.signedBody(message), now, (p) =>
          options.onProgress?.(p.done, p.total, `${p.stage} ${p.label}`),
        )
        return {
          now,
          proof: result.proof,
          publicInputFields: result.proof,
          publicInputs: { claim: JSON.stringify(result.claim) },
        }
      } catch (error) {
        // Nothing here is a transient failure: the same body and the same circuits fail the same
        // way next time. A retry belongs to the caller that changes something.
        throw new ProveFailure(error instanceof Error ? error.message : String(error), false)
      }
    },
  }
}
