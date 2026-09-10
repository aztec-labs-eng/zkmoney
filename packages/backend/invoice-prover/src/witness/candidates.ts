/**
 * The candidate set, and the pre-flight the circuit would otherwise fail on.
 *
 * `candidate_offsets` is a COMPACTION, not a choice. The circuit tests every byte offset in the
 * scan window and constrains this list to be exactly the matching set — same count, each entry
 * matching, strictly increasing — so a prover cannot present a convenient subset. It exists only so
 * the quadratic feature loops run over MAX_CANDIDATES rather than over the whole body.
 *
 * Offsets index the SCAN WINDOW, which is one text part of the canonicalised body with its transfer
 * encoding stripped and its characters folded to one byte each — what `part` and `decode` hand the
 * classifier. `mail-core`'s `textParts` cuts that window, so one definition serves both sides: the
 * boundary out of Content-Type, the first `text/*` leaf, and the transfer encoding the part's own
 * headers name. An offset into the whole body would be an offset into a window the circuit never
 * scans.
 *
 * The boundary is taken from the DELIVERED headers and the circuit takes it from the signed
 * preimage. Where `h=` does not cover Content-Type the two can differ, and the circuit is the one
 * that decides: a delimiter carrying a boundary the signature never fixed is not in the signed
 * body, so it refuses rather than reading a window nobody signed.
 *
 * The window is read as latin1, where one character is one byte and '£' is a single byte, so a
 * string index is a byte offset.
 *
 * The margin gate here is a pre-flight, not a result. It refuses a body the circuit would reject
 * anyway, and the amount it computed on the way is deliberately dropped: the only figure this
 * service reports is one that came back out of a proof.
 */

import { MAX_CANDIDATES, MIN_MARGIN, WEIGHTS } from "./circuit.js"
import { candidates, classify, poseidon2, textParts } from "./oracle.js"

export interface ClassifyWitness {
  candidateOffsets: number[]
  weightsHash: bigint
}

/** Poseidon2 over the compiled-in weights. The circuit's tripwire against an unregenerated corpus. */
export const weightsHash = (): bigint => poseidon2(WEIGHTS.map((w) => BigInt(w)))

/**
 * The bytes `part` and `decode` hand the classifier: the first `text/*` leaf of the signed body,
 * decoded. A body that declares no boundary has one part, which is the body itself — the circuit
 * refuses that shape, and refusing it here names why instead of spending a proof on it.
 */
export function scanWindow(canonical: Buffer, headers: string): string {
  if (!/^content-type:.*boundary=/ims.test(headers)) {
    throw new Error("the signed headers declare no MIME boundary")
  }
  const { parts } = textParts({ headers, body: canonical.toString("latin1") })
  const window = parts[0]
  if (window === undefined) throw new Error("the signed body carries no text part")
  return window
}

export function classifyWitness(canonical: Buffer, headers: string): ClassifyWitness {
  const text = scanWindow(canonical, headers)
  const found = candidates(text)

  if (found.length === 0) throw new Error("the signed body carries no currency figure")
  if (found.length > MAX_CANDIDATES) {
    throw new Error(
      `the signed body carries ${found.length} currency figures, over the circuit's ${MAX_CANDIDATES}`,
    )
  }

  const picked = classify(text)
  if (!picked) throw new Error("the signed body carries no payable total")
  // Both are hundredths already. Scaling one of them again made the gate pass everything.
  if (picked.margin < MIN_MARGIN) {
    throw new Error("payable total is ambiguous")
  }

  return {
    candidateOffsets: found.map((c) => c.offset),
    weightsHash: weightsHash(),
  }
}
