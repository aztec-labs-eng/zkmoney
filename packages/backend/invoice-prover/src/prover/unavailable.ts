/**
 * What the service does with a complete witness and no circuit to run it through.
 *
 * It refuses. A prover is trusted for availability and never for correctness, so the one thing it
 * must not do when it cannot prove is answer as though it had: an off-circuit classification
 * returned in the shape of a result is indistinguishable to the caller from a proof and is
 * worthless to a verifier. The witness is still built first — a message that could not be proved
 * anyway is refused for that reason instead of this one.
 */

import { HttpError } from "../httpError.js"
import type { Prover } from "./index.js"

export function unavailableProver(): Prover {
  return {
    circuit: null,
    prove() {
      return Promise.reject(
        new HttpError(503, "no proving circuit is configured", {
          details: { reason: "circuit_unavailable" },
        }),
      )
    },
  }
}
