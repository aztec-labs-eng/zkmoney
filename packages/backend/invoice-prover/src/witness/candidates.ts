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
 * classifier. Building that window here is the open seam: this function is still handed the whole
 * canonicalised body, so its offsets are the body's and the circuit will refuse them for any
 * message whose text part is encoded or nested. The window belongs beside `textParts` in
 * `@obsidion/mail-core`, so that one definition serves both sides.
 *
 * The window is read as latin1, where one character is one byte and '£' is a single byte, so a
 * string index is a byte offset.
 *
 * The margin gate here is a pre-flight, not a result. It refuses a body the circuit would reject
 * anyway, and the amount it computed on the way is deliberately dropped: the only figure this
 * service reports is one that came back out of a proof.
 */

import { MAX_CANDIDATES, MIN_MARGIN, WEIGHTS } from "./circuit.js"
import { candidates, classify, poseidon2 } from "./oracle.js"

export interface ClassifyWitness {
  candidateOffsets: number[]
  weightsHash: bigint
}

/** Poseidon2 over the compiled-in weights. The circuit's tripwire against an unregenerated corpus. */
export const weightsHash = (): bigint => poseidon2(WEIGHTS.map((w) => BigInt(w)))

export function classifyWitness(body: Buffer): ClassifyWitness {
  const text = body.toString("latin1")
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
